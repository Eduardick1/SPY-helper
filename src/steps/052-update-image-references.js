/**
 * After `051-responsive-srcset` (picture-to-img unwrap), applies **all** landing-local image URL rewrites from
 * `<outputDir>/image-mapping.json` (single source of truth). Earlier steps (notably `05-media`) no longer
 * patch references — they only convert files on disk and record `ctx.stats.media.imageUsedInByOldPath`.
 *
 * **totalProcessed** (JSON + stats): count of raster rows in `mappings` (one per `media.images`
 * conversion — skipped small rasters are omitted because they never appear in `media.images`).
 *
 * **JS limitations:** only quoted string literals containing the exact old path (', ", or `) are
 * rewritten, plus a plain substring pass for `url(old)`-style fragments already covered by CSS.
 * Dynamic path assembly is not handled.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import postcss from 'postcss';
import valueParser from 'postcss-value-parser';
import { Step } from '../pipeline/Step.js';
import {
  atomicWriteFile,
  collectFiles,
  ensureDir,
  isFile,
  relPath,
} from '../utils/fs-ext.js';
import { loadHtml, renderHtml } from '../utils/html-parser.js';
import { openRasterForDecode } from '../utils/sharp-decode.js';
import { ensureVideoPosters } from './05-media.js';
import {
  buildNumberedVideoAliasMappings,
  resolveNumberedVideoAbsByIndex,
} from '../utils/numbered-video-aliases.js';
import { localRefPathVariants } from '../utils/ref-path-variants.js';

const IGNORE_DIRS = ['node_modules', '.git', '__MACOSX'];

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function stripQueryHash(s) {
  const q = s.indexOf('?');
  const h = s.indexOf('#');
  let cut = Infinity;
  if (q !== -1) cut = Math.min(cut, q);
  if (h !== -1) cut = Math.min(cut, h);
  return Number.isFinite(cut) ? s.slice(0, cut) : s;
}

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isTraversalLikeLocalRef(value) {
  const normalized = String(value || '').trim().replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/')) return false;
  return /(?:^|\/)\.\.(?:\/|$)/.test(normalized);
}

function flattenPathAlias(value) {
  const normalized = String(value || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized) return '';
  const parts = normalized.split('/').filter(Boolean);
  if (!parts.length) return '';
  return parts.join('_');
}

function canonicalMediaDirForExt(ext) {
  const lc = String(ext || '').toLowerCase();
  if (['.mp4', '.webm', '.mov', '.m4v', '.ogv', '.mkv'].includes(lc)) return 'video';
  if (['.mp3', '.wav', '.ogg', '.aac', '.m4a'].includes(lc)) return 'audio';
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp', '.svg'].includes(lc)) return 'images';
  return null;
}

async function loadSharp() {
  try {
    const mod = await import('sharp');
    return mod.default || mod;
  } catch {
    return null;
  }
}

function hasBinary(binary) {
  return new Promise((resolve) => {
    const proc = spawn(binary, ['-version'], { stdio: 'ignore' });
    proc.on('error', () => resolve(false));
    proc.on('exit', (code) => resolve(code === 0 || code === 1));
  });
}

function landingRelCandidatesForRef(pathPart, fileDirRelPosix) {
  const out = [];
  const seen = new Set();
  for (const variant of localRefPathVariants(pathPart)) {
    const normalizedPath = variant.replace(/\\/g, '/');
    const isAbsolute = normalizedPath.startsWith('/');
    const withoutLeadingSlash = normalizedPath.replace(/^\//, '');
    const asFileDirBased = isAbsolute
      ? ''
      : path.posix.normalize(
        fileDirRelPosix && fileDirRelPosix !== '.'
          ? `${fileDirRelPosix}/${normalizedPath}`
          : normalizedPath,
      );
    const raw = [
      normalizedPath,
      withoutLeadingSlash,
      asFileDirBased,
      normalizedPath.replace(/^\.\//, ''),
    ].map((c) => path.posix.normalize(c));
    for (const c of raw) {
      if (!c || seen.has(c)) continue;
      seen.add(c);
      out.push(c);
    }
  }

  const decoded = safeDecodeURIComponent(pathPart).replace(/\\/g, '/');
  if (isTraversalLikeLocalRef(decoded)) {
    const ext = path.posix.extname(decoded).toLowerCase();
    const canonicalDir = canonicalMediaDirForExt(ext);
    const flattened = flattenPathAlias(decoded);
    if (canonicalDir && flattened) {
      const canonical = path.posix.normalize(`${canonicalDir}/${flattened}`);
      if (!seen.has(canonical)) {
        seen.add(canonical);
        out.push(canonical);
      }
    }
  }

  return out;
}

function rewriteRefToNew(oldLandingRel, newLandingRel, fileDirRelPosix, originalToken) {
  const qhMatch = originalToken.match(/([?#].*)$/);
  const qhPart = qhMatch ? qhMatch[1] : '';
  const pathOnly = stripQueryHash(originalToken).replace(/\\/g, '/');

  const rewrittenRel = fileDirRelPosix && fileDirRelPosix !== '.'
    ? path.posix.relative(fileDirRelPosix, newLandingRel)
    : newLandingRel;

  let out = rewrittenRel;
  if (pathOnly.startsWith('/')) out = `/${newLandingRel}`;
  else if (pathOnly.startsWith('./')) {
    out = rewrittenRel.startsWith('.') ? rewrittenRel : `./${rewrittenRel}`;
  }
  return `${out}${qhPart}`;
}

/**
 * @param {object} ctx pipeline context (`paths`, `stats`, `config`, `flags`)
 * @returns {Promise<{ mappings: object[], totalProcessed: number, nameConflicts: number }>}
 */
export async function buildImageMappingPayload(ctx) {
  const images = ctx.stats?.media?.images || [];
  const videos = ctx.stats?.media?.videos || [];
  const usedInObj = ctx.stats?.media?.imageUsedInByOldPath || {};

  const mappings = [];
  for (const row of images) {
    const oldPath = toPosix(row.from);
    const mediaTo = toPosix(row.to);
    const usedIn = Array.isArray(usedInObj[oldPath]) ? usedInObj[oldPath] : [];

    const newPath = mediaTo;
    let width = null;
    const format = (path.posix.extname(mediaTo).replace(/^\./, '') || 'webp').toLowerCase();

    const land = ctx.paths.landingDir;
    const abs = path.join(land, ...mediaTo.split('/'));
    try {
      const buf = await fs.readFile(abs);
      const meta = await openRasterForDecode(buf).metadata();
      width = meta.width || null;
    } catch {
      width = null;
    }

    mappings.push({
      oldPath,
      newPath,
      originalName: path.posix.basename(oldPath),
      newName: path.posix.basename(newPath),
      width: width ?? null,
      format,
      usedIn,
    });
  }

  for (const row of videos) {
    const oldPath = toPosix(row.from);
    const newPath = toPosix(row.to);
    mappings.push({
      oldPath,
      newPath,
      originalName: path.posix.basename(oldPath),
      newName: path.posix.basename(newPath),
      width: null,
      format: (path.posix.extname(newPath).replace(/^\./, '') || 'webm').toLowerCase(),
      usedIn: [],
    });
  }

  const land = ctx.paths?.landingDir;
  if (land) {
    const aliasRows = await buildNumberedVideoAliasMappings(land, videos);
    const seenOld = new Set(mappings.map((m) => m.oldPath));
    for (const { oldPath, newPath } of aliasRows) {
      if (seenOld.has(oldPath)) continue;
      seenOld.add(oldPath);
      mappings.push({
        oldPath,
        newPath,
        originalName: path.posix.basename(oldPath),
        newName: path.posix.basename(newPath),
        width: null,
        format: (path.posix.extname(newPath).replace(/^\./, '') || 'webm').toLowerCase(),
        usedIn: [],
      });
    }
  }

  mappings.sort((a, b) => b.oldPath.length - a.oldPath.length);

  const nameConflicts = (ctx.stats?.media?.rasterNameConflicts || 0)
    + (ctx.stats?.imageMappingNameConflicts || 0);

  return {
    mappings,
    totalProcessed: mappings.length,
    nameConflicts,
  };
}

const VIDEO_WEBM_EXT = new Set(['.webm', '.mp4', '.mov', '.m4v', '.ogv', '.mkv']);

function mappedRefForCandidates(candidates, oldToNew, fileDirRelPosix, originalToken) {
  for (const c of candidates) {
    if (oldToNew.has(c)) {
      return rewriteRefToNew(c, oldToNew.get(c), fileDirRelPosix, originalToken);
    }
  }
  return null;
}

function upsertWebmSource($, $video, webmRef) {
  const $sources = $video.find('source[src]');
  let updated = false;
  for (const sourceEl of $sources.toArray()) {
    const $s = $(sourceEl);
    const type = ($s.attr('type') || '').toLowerCase();
    const src = ($s.attr('src') || '').toLowerCase();
    if (type.includes('webm') || src.endsWith('.webm')) {
      $s.attr('src', webmRef);
      $s.attr('type', 'video/webm');
      updated = true;
      break;
    }
  }
  if (!updated) {
    $video.append(`<source src="${webmRef}" type="video/webm">`);
  }
}

/**
 * Restore video refs stripped by fix-broken-refs and wire converted webm / poster paths.
 */
export async function repairVideoElements($, oldToNew, landingDir, htmlAbs) {
  const fileDirRelPosix = toPosix(path.relative(landingDir, path.dirname(htmlAbs))) || '.';
  const fileDir = path.dirname(htmlAbs);
  const land = path.resolve(landingDir);
  let changed = false;
  let videoIndex = 0;

  for (const el of $('video').toArray()) {
    const $v = $(el);
    const brokenRef = ($v.attr('data-broken-ref') || '').trim();
    if (brokenRef) {
      const stripped = stripQueryHash(brokenRef).replace(/\\/g, '/');
      const candidates = landingRelCandidatesForRef(stripped, fileDirRelPosix);
      const mapped = mappedRefForCandidates(candidates, oldToNew, fileDirRelPosix, brokenRef);
      if (mapped) {
        const ext = path.posix.extname(stripQueryHash(mapped)).toLowerCase();
        if (VIDEO_WEBM_EXT.has(ext)) {
          const directSrc = ($v.attr('src') || '').trim();
          if (!directSrc || directSrc === brokenRef) {
            $v.attr('src', mapped);
          } else {
            upsertWebmSource($, $v, mapped);
          }
        } else {
          $v.attr('poster', mapped);
        }
        $v.removeAttr('data-broken-ref');
        changed = true;
      } else {
        $v.removeAttr('data-broken-ref');
        changed = true;
      }
    }

    const directSrc = ($v.attr('src') || '').trim();
    if (directSrc) {
      const stripped = stripQueryHash(directSrc).replace(/\\/g, '/');
      const candidates = landingRelCandidatesForRef(stripped, fileDirRelPosix);
      for (const c of candidates) {
        if (!oldToNew.has(c)) continue;
        const neu = oldToNew.get(c);
        if (path.posix.extname(neu).toLowerCase() === '.webm') {
          const rewritten = rewriteRefToNew(c, neu, fileDirRelPosix, directSrc);
          if (rewritten !== directSrc) {
            $v.attr('src', rewritten);
            changed = true;
          }
          break;
        }
      }
    }

    let hasPlayableSource = false;
    const direct = ($v.attr('src') || '').trim();
    if (direct && !/^(?:https?:|data:|\/\/)/i.test(direct)) {
      const abs = path.resolve(fileDir, stripQueryHash(direct).replace(/\\/g, '/'));
      if (abs.startsWith(land) && await isFile(abs)) hasPlayableSource = true;
    }
    for (const sourceEl of $v.find('source[src]').toArray()) {
      const src = ($(sourceEl).attr('src') || '').trim();
      if (!src || /^(?:https?:|data:|\/\/)/i.test(src)) continue;
      const abs = path.resolve(fileDir, stripQueryHash(src).replace(/\\/g, '/'));
      if (abs.startsWith(land) && await isFile(abs)) {
        hasPlayableSource = true;
        break;
      }
    }

    if (!hasPlayableSource) {
      let fallbackInserted = false;
      const numberedAbs = await resolveNumberedVideoAbsByIndex(videoIndex, landingDir, oldToNew);
      if (numberedAbs) {
        const numberedRel = toPosix(path.relative(landingDir, numberedAbs));
        const rewritten = fileDirRelPosix && fileDirRelPosix !== '.'
          ? path.posix.relative(fileDirRelPosix, numberedRel)
          : numberedRel;
        const webmRef = rewritten.startsWith('.') ? rewritten : `./${rewritten}`;
        upsertWebmSource($, $v, webmRef);
        changed = true;
        fallbackInserted = true;
      }

      if (!fallbackInserted) {
        for (const [oldP, newP] of oldToNew) {
          if (path.posix.extname(newP).toLowerCase() !== '.webm') continue;
          const neuAbs = path.join(landingDir, ...newP.split('/'));
          if (!(await isFile(neuAbs))) continue;
          const rewritten = fileDirRelPosix && fileDirRelPosix !== '.'
            ? path.posix.relative(fileDirRelPosix, newP)
            : newP;
          const webmRef = rewritten.startsWith('.') ? rewritten : `./${rewritten}`;
          upsertWebmSource($, $v, webmRef);
          changed = true;
          break;
        }
      }
    }

    const poster = ($v.attr('poster') || '').trim();
    if (poster && !/^(?:https?:|data:|\/\/)/i.test(poster)) {
      const stripped = stripQueryHash(poster).replace(/\\/g, '/');
      const abs = path.resolve(fileDir, stripped);
      if (abs.startsWith(land) && !(await isFile(abs))) {
        const candidates = landingRelCandidatesForRef(stripped, fileDirRelPosix);
        const mapped = mappedRefForCandidates(candidates, oldToNew, fileDirRelPosix, poster);
        if (mapped) {
          $v.attr('poster', mapped);
          changed = true;
        }
      }
    }

    for (const sourceEl of $v.find('source[src]').toArray()) {
      const src = ($(sourceEl).attr('src') || '').trim().toLowerCase();
      if (src.includes('.webm') && ($(sourceEl).attr('type') || '').toLowerCase() !== 'video/webm') {
        $(sourceEl).attr('type', 'video/webm');
        changed = true;
      }
    }
    videoIndex++;
  }

  return changed;
}

function rewriteSrcsetValue(srcsetVal, fileDirRelPosix, oldToNew) {
  if (!srcsetVal || !srcsetVal.trim()) return srcsetVal;
  const parts = srcsetVal.split(',').map((p) => p.trim()).filter(Boolean);
  const out = [];
  for (const part of parts) {
    const m = part.match(/^(\S+)(\s+.+)?$/);
    if (!m) {
      out.push(part);
      continue;
    }
    const urlPart = m[1];
    const desc = m[2] || '';
    const stripped = stripQueryHash(urlPart);
    const candidates = landingRelCandidatesForRef(stripped, fileDirRelPosix);
    let neu = null;
    for (const c of candidates) {
      if (oldToNew.has(c)) {
        neu = rewriteRefToNew(c, oldToNew.get(c), fileDirRelPosix, urlPart);
        break;
      }
    }
    out.push(neu ? `${neu}${desc}` : part);
  }
  return out.join(', ');
}

async function patchHtmlFile(raw, fileAbs, landingDir, oldToNew) {
  const fileDirRelPosix = toPosix(path.relative(landingDir, path.dirname(fileAbs))) || '.';
  const $ = loadHtml(raw);
  let changed = false;

  const touchAttr = (el, attr) => {
    const v = ($(el).attr(attr) || '').trim();
    if (!v) return;
    const stripped = stripQueryHash(v).replace(/\\/g, '/');
    if (/^(?:https?:|data:|mailto:|tel:|javascript:|about:|blob:)/i.test(stripped) || stripped.startsWith('//')) {
      return;
    }
    const candidates = landingRelCandidatesForRef(stripped, fileDirRelPosix);
    for (const c of candidates) {
      if (oldToNew.has(c)) {
        const neu = rewriteRefToNew(c, oldToNew.get(c), fileDirRelPosix, v);
        $(el).attr(attr, neu);
        changed = true;
        return;
      }
    }
  };

  const SRCSET_TAGS = ['img', 'source'];
  for (const tag of SRCSET_TAGS) {
    for (const el of $(`${tag}[srcset]`).toArray()) {
      const v = ($(el).attr('srcset') || '').trim();
      if (!v) continue;
      const next = rewriteSrcsetValue(v, fileDirRelPosix, oldToNew);
      if (next !== v) {
        $(el).attr('srcset', next);
        changed = true;
      }
    }
  }

  const htmlAttrsToPatch = [
    ['img[src]', 'src'],
    ['video[src]', 'src'],
    ['video source[src]', 'src'],
    ['video[poster]', 'poster'],
    ['audio[src]', 'src'],
    ['script[src]', 'src'],
    ['link[href]', 'href'],
  ];
  for (const [sel, attr] of htmlAttrsToPatch) {
    for (const el of $(sel).toArray()) {
      touchAttr(el, attr);
    }
  }

  if (await repairVideoElements($, oldToNew, landingDir, fileAbs)) {
    changed = true;
  }

  return changed ? renderHtml($) : null;
}

function rewriteCssUrls(value, fileDirRelPosix, oldToNew) {
  const parsed = valueParser(value);
  parsed.walk((node) => {
    if (node.type !== 'function' || node.value.toLowerCase() !== 'url') return;
    const inner = node.nodes[0];
    if (!inner) return;
    let raw = '';
    let quote = '';
    if (inner.type === 'string') {
      raw = inner.value;
      quote = inner.quote || '';
    } else if (inner.type === 'word') {
      raw = inner.value;
    } else return;
    if (!raw || /^(?:https?:|data:|#)/i.test(raw) || raw.startsWith('//')) return;
    const stripped = stripQueryHash(raw).replace(/\\/g, '/');
    const candidates = landingRelCandidatesForRef(stripped, fileDirRelPosix);
    for (const c of candidates) {
      if (oldToNew.has(c)) {
        const neu = rewriteRefToNew(c, oldToNew.get(c), fileDirRelPosix, raw);
        if (inner.type === 'string') {
          inner.value = neu;
          inner.quote = quote || (neu.includes(')') ? '"' : "'");
        } else {
          inner.value = neu;
        }
        break;
      }
    }
  });
  return parsed.toString();
}

function patchCssRoot(root, fileDirRelPosix, oldToNew) {
  let changed = false;
  root.walkDecls((decl) => {
    const next = rewriteCssUrls(decl.value, fileDirRelPosix, oldToNew);
    if (next !== decl.value) {
      decl.value = next;
      changed = true;
    }
  });
  root.walkAtRules('import', (rule) => {
    const next = rewriteCssUrls(rule.params, fileDirRelPosix, oldToNew);
    if (next !== rule.params) {
      rule.params = next;
      changed = true;
    }
  });
  return changed;
}

function patchJsFile(code, oldToNewSorted) {
  let out = code;
  let hits = 0;
  for (const [oldP, newP] of oldToNewSorted) {
    if (!oldP || oldP === newP) continue;
    for (const q of ['"', "'", '`']) {
      const needle = `${q}${oldP}${q}`;
      const withDot = `${q}./${oldP}${q}`;
      const neu = `${q}${newP}${q}`;
      const neuDot = `${q}./${newP}${q}`;
      if (out.includes(needle)) {
        out = out.split(needle).join(neu);
        hits++;
      }
      if (out.includes(withDot)) {
        out = out.split(withDot).join(neuDot);
        hits++;
      }
    }
  }
  return { code: out, hits };
}

export class UpdateImageReferencesStep extends Step {
  get name() { return 'update-image-references'; }
  get order() { return 52; }

  async isEnabled(ctx) {
    if (ctx.flags.skipMedia) return false;
    const imgs = ctx.stats?.media?.images;
    const vids = ctx.stats?.media?.videos;
    return (Array.isArray(imgs) && imgs.length > 0)
      || (Array.isArray(vids) && vids.length > 0);
  }

  async run(ctx) {
    const { landingDir, outputDir, projectName } = ctx.paths;
    const { logger, flags } = ctx;
    if (!landingDir) throw new Error('UpdateImageReferencesStep: landingDir is not set');
    if (!projectName) throw new Error('UpdateImageReferencesStep: projectName is not set');

    const payload = await buildImageMappingPayload(ctx);
    const mappingAbs = path.join(outputDir, 'image-mapping.json');
    const mappingRel = toPosix(path.relative(outputDir, mappingAbs));
    if (!flags.dryRun) {
      await ensureDir(path.dirname(mappingAbs));
    }

    const oldToNew = new Map(payload.mappings.map((m) => [m.oldPath, m.newPath]));
    const sortedPairs = [...oldToNew].sort((a, b) => b[0].length - a[0].length);

    if (flags.dryRun) {
      logger.info('[dry-run] skipping image-mapping.json write and reference rewrites');
      ctx.stats.imageMapping = {
        ...payload,
        mappingPath: mappingAbs,
        mappingRel,
        dryRun: true,
        refRewrite: { filesTouched: 0, jsLiteralHits: 0 },
      };
      return;
    }

    const generatedAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const doc = {
      mappings: payload.mappings,
      generatedAt,
      totalProcessed: payload.totalProcessed,
    };
    await atomicWriteFile(mappingAbs, `${JSON.stringify(doc, null, 2)}\n`);

    const files = await collectFiles(landingDir, {
      extensions: ['.html', '.htm', '.css', '.js', '.mjs'],
      excludeDirs: [...IGNORE_DIRS],
    });

    let filesTouched = 0;
    let jsLiteralHits = 0;

    for (const file of files) {
      const ext = path.extname(file).toLowerCase();
      const raw = await fs.readFile(file, 'utf8');
      const fileDirRelPosix = toPosix(path.relative(landingDir, path.dirname(file))) || '.';
      let next = raw;
      let changed = false;

      if (ext === '.html' || ext === '.htm') {
        const htmlOut = await patchHtmlFile(raw, file, landingDir, oldToNew);
        if (htmlOut) {
          next = htmlOut;
          changed = true;
        }
      } else if (ext === '.css') {
        try {
          const root = postcss.parse(raw, { from: file });
          if (patchCssRoot(root, fileDirRelPosix, oldToNew)) {
            next = root.toString();
            changed = true;
          }
        } catch (err) {
          ctx.addWarning('update-image-references', `postcss parse failed ${relPath(landingDir, file)}: ${err.message}`);
        }
      } else if (ext === '.js' || ext === '.mjs') {
        const { code, hits } = patchJsFile(raw, sortedPairs);
        if (hits) jsLiteralHits += hits;
        if (code !== raw) {
          next = code;
          changed = true;
        }
      }

      if (changed) {
        await atomicWriteFile(file, next);
        filesTouched++;
      }
    }

    let videoPosterHtmlFilesTouched = 0;
    const hasVideos = Array.isArray(ctx.stats?.media?.videos) && ctx.stats.media.videos.length > 0;
    const hasPlayableVideoMappings = payload.mappings.some((m) => {
      const ext = path.posix.extname(m.newPath).toLowerCase();
      return VIDEO_WEBM_EXT.has(ext);
    });
    if (hasVideos || hasPlayableVideoMappings) {
      const sharp = await loadSharp();
      const ffmpegAvailable = await hasBinary('ffmpeg');
      if (sharp && ffmpegAvailable) {
        const posterResult = await ensureVideoPosters({
          landingDir,
          ffmpegAvailable,
          sharp,
          logger,
          oldToNew,
        });
        videoPosterHtmlFilesTouched = posterResult.filesTouched || 0;
      } else if (!sharp) {
        ctx.addWarning('update-image-references', 'sharp is not installed — skipping video poster generation');
      } else if (!ffmpegAvailable) {
        ctx.addWarning('update-image-references', 'ffmpeg not found on PATH — skipping video poster generation');
      }
    }

    ctx.stats.imageMapping = {
      ...payload,
      mappingPath: mappingAbs,
      mappingRel,
      refRewrite: {
        filesTouched,
        jsLiteralHits,
      },
      videoPosterHtmlFilesTouched,
    };

    logger.info(
      `Image references: ${payload.totalProcessed} mapping(s), ${filesTouched} file(s) patched → ${toPosix(path.relative(outputDir, mappingAbs))}`,
    );
  }
}

export const __test__ = {
  buildImageMappingPayload,
  stripQueryHash,
  landingRelCandidatesForRef,
  rewriteRefToNew,
  rewriteSrcsetValue,
  patchJsFile,
  repairVideoElements,
};
