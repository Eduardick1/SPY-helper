import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Step } from '../pipeline/Step.js';
import {
  atomicWriteFile,
  collectFiles,
  ensureDir,
  exists,
  formatBytes,
  isFile,
  relPath,
} from '../utils/fs-ext.js';
import { localRefPathVariants } from '../utils/ref-path-variants.js';
import { collectUsedInByOldPath } from '../utils/collect-image-used-in.js';
import { loadHtml, renderHtml } from '../utils/html-parser.js';
import { shortHash } from '../utils/url-ext.js';
import { openRasterForDecode } from '../utils/sharp-decode.js';
import { resolveNumberedVideoAbsByIndex } from '../utils/numbered-video-aliases.js';

/**
 * Max original file size (bytes) for classifying a raster as "small": **no** WebP/AVIF conversion in
 * `convertImages` (source PNG/JPEG/etc. stays on disk), and no `<picture>` wrapping (see
 * picture-to-img step). Prefer `media.smallImageMaxBytes`; if omitted, `media.minBytesForWebp` when
 * set to a **positive** number is treated as this threshold (repurposed from the old knob).
 */
export const SMALL_IMAGE_MAX_BYTES_DEFAULT = 10240;

export function resolveSmallImageMaxBytes(media = {}) {
  if (media.smallImageMaxBytes != null) {
    const n = Number(media.smallImageMaxBytes);
    return Number.isFinite(n) && n >= 0 ? n : SMALL_IMAGE_MAX_BYTES_DEFAULT;
  }
  const mb = media.minBytesForWebp;
  if (mb != null && Number(mb) > 0) return Number(mb);
  return SMALL_IMAGE_MAX_BYTES_DEFAULT;
}
const IMG_MAX_BYTES = 100 * 1024;
const IMG_EXTS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.avif', '.bmp']);
const IMG_SKIP_EXTS = new Set(['.svg', '.ico']);
const VID_EXTS = new Set(['.mp4', '.mov', '.m4v', '.ogv', '.mkv']);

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

function runCmd(binary, args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', d => { stderr += d.toString(); });
    proc.on('error', reject);
    proc.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${binary} exit ${code}: ${stderr.slice(-400)}`));
    });
  });
}

/**
 * Recompress raster images (especially WebP output from convertImages) so that
 * file size is <= 100KB when possible, without changing filenames (safe for references).
 */
async function squeezeImagesTo100kb({ landingDir, sharp, errors, addWarning }) {
  if (!sharp) return [];
  const all = await collectFiles(landingDir, { extensions: ['.webp', '.avif', '.png', '.jpg', '.jpeg'] });
  const out = [];
  for (const abs of all) {
    let st;
    try { st = await fs.stat(abs); } catch { continue; }
    if (st.size <= IMG_MAX_BYTES) continue;

    const rel = relPath(landingDir, abs);
    const ext = path.extname(abs).toLowerCase();
    let inputBuf;
    try {
      inputBuf = await fs.readFile(abs);
    } catch (err) {
      errors.push({ file: rel, error: err.message });
      continue;
    }

    const meta = await openRasterForDecode(inputBuf).metadata();
    const origW = meta.width || null;
    const qualities = [70, 60, 50, 40, 32, 24];
    const maxWidths = [null, 1920, 1600, 1280, 1024, 800, 640, 480];
    let best = null;
    let done = false;
    for (const mw of maxWidths) {
      for (const q of qualities) {
        try {
          let chain = openRasterForDecode(inputBuf);
          if (mw && origW && origW > mw) {
            chain = chain.resize({ width: mw, withoutEnlargement: true });
          }
          const buf = ext === '.avif'
            ? await chain.avif({ quality: q, effort: 4 }).toBuffer()
            : await chain.webp({ quality: q, effort: 4 }).toBuffer();
          if (!best || buf.length < best.length) best = buf;
          if (buf.length <= IMG_MAX_BYTES) {
            const before = st.size;
            await atomicWriteFile(abs, buf);
            out.push({ file: rel, before, after: buf.length, quality: q, maxWidth: mw });
            best = null;
            done = true;
            break;
          }
        } catch (err) {
          errors.push({ file: rel, error: err.message });
        }
      }
      if (done) break;
    }

    if (best) {
      try {
        const before = (await fs.stat(abs)).size;
        if (before > IMG_MAX_BYTES) {
          await atomicWriteFile(abs, best);
          out.push({ file: rel, before, after: best.length, note: 'best-effort' });
          if ((await fs.stat(abs)).size > IMG_MAX_BYTES) {
            addWarning('media', `Файл изображения всё ещё > 100 КБ после сжатия: ${rel}`);
          }
        }
      } catch (err) {
        errors.push({ file: rel, error: err.message });
      }
    }
  }
  return out;
}

async function convertImages({
  landingDir,
  sharp,
  smallImageMaxBytes = SMALL_IMAGE_MAX_BYTES_DEFAULT,
  preferAvif = false,
  onRasterNameConflict,
}) {
  if (!sharp) {
    return { converted: [], errors: [], smallRasterRel: [] };
  }
  const outExt = preferAvif ? '.avif' : '.webp';
  const all = await collectFiles(landingDir, {});
  const candidates = all.filter(f => IMG_EXTS.has(path.extname(f).toLowerCase()));
  const converted = [];
  const errors = [];
  /** Landing-relative posix paths of tiny rasters left as original format (skipped conversion). */
  const smallRasterRel = [];
  for (const src of candidates) {
    const ext = path.extname(src).toLowerCase();
    if (IMG_SKIP_EXTS.has(ext)) continue;
    let stat;
    try { stat = await fs.stat(src); } catch { continue; }
    if (stat.size === 0) continue;
    if (stat.size < smallImageMaxBytes) {
      smallRasterRel.push(relPath(landingDir, src).split(path.sep).join('/'));
      continue;
    }
    let target = src.replace(/\.[^.]+$/, outExt);
    if (target !== src && (await exists(target))) {
      const dir = path.dirname(src);
      const stem = path.basename(src, ext);
      const oldRelPosix = relPath(landingDir, src).split(path.sep).join('/');
      let salt = 0;
      while (salt < 32) {
        // Landing-relative path (not absolute) so collision tags match across machines and 051 lookups.
        const tag = shortHash(`${oldRelPosix}|${salt}`, 4);
        const candidate = path.join(dir, `${stem}-${tag}${outExt}`);
        if (!(await exists(candidate))) {
          target = candidate;
          onRasterNameConflict?.();
          break;
        }
        salt++;
      }
    }
    try {
      const buf = preferAvif
        ? await openRasterForDecode(src).avif({ quality: 80, effort: 4 }).toBuffer()
        : await openRasterForDecode(src).webp({ quality: 80 }).toBuffer();
      await atomicWriteFile(target, buf);
      if (target !== src) await fs.unlink(src).catch(() => {});
      const oldRel = relPath(landingDir, src);
      const newRel = relPath(landingDir, target);
      converted.push({ from: oldRel, to: newRel, before: stat.size, after: buf.length });
    } catch (err) {
      errors.push({ file: relPath(landingDir, src), error: err.message });
    }
  }
  return { converted, errors, smallRasterRel };
}

async function convertVideos({ landingDir, ffmpegAvailable, runCmdImpl = runCmd }) {
  if (!ffmpegAvailable) {
    return { converted: [], errors: [] };
  }
  const all = await collectFiles(landingDir, {});
  const candidates = all.filter(f => VID_EXTS.has(path.extname(f).toLowerCase()));
  const converted = [];
  const errors = [];
  for (const src of candidates) {
    const target = src.replace(/\.[^.]+$/, '.webm');
    let beforeStat;
    try { beforeStat = await fs.stat(src); } catch { continue; }
    try {
      await runCmdImpl('ffmpeg', [
        '-y', '-loglevel', 'error',
        '-i', src,
        '-c:v', 'libvpx-vp9',
        '-crf', '33',
        '-b:v', '0',
        '-c:a', 'libopus',
        '-row-mt', '1',
        target,
      ]);
      const afterStat = await fs.stat(target);
      if (target !== src) await fs.unlink(src).catch(() => {});
      const oldRel = relPath(landingDir, src);
      const newRel = relPath(landingDir, target);
      converted.push({ from: oldRel, to: newRel, before: beforeStat.size, after: afterStat.size });
    } catch (err) {
      errors.push({ file: relPath(landingDir, src), error: err.message });
    }
  }
  return { converted, errors };
}

function stripQueryVideo(src) {
  const q = src.indexOf('?');
  const h = src.indexOf('#');
  let cut = Infinity;
  if (q !== -1) cut = Math.min(cut, q);
  if (h !== -1) cut = Math.min(cut, h);
  return Number.isFinite(cut) ? src.slice(0, cut) : src;
}

export function pickVideoSourceForPoster($, $video) {
  const directSrc = ($video.attr('src') || '').trim();
  if (directSrc) return directSrc;
  for (const sourceEl of $video.find('source[src]').toArray()) {
    const src = ($(sourceEl).attr('src') || '').trim();
    if (src) return src;
  }
  return '';
}

function landingRelCandidatesForVideoRef(pathPart, fileDirRelPosix) {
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
    for (const c of [normalizedPath, withoutLeadingSlash, asFileDirBased, normalizedPath.replace(/^\.\//, '')]) {
      if (!c || seen.has(c)) continue;
      seen.add(c);
      out.push(c);
    }
  }
  return out;
}

function resolveMappedVideoAbs(brokenRef, fileDirRelPosix, landingDir, oldToNew) {
  if (!oldToNew?.size || !brokenRef) return null;
  const stripped = stripQueryVideo(brokenRef).replace(/\\/g, '/');
  for (const c of landingRelCandidatesForVideoRef(stripped, fileDirRelPosix)) {
    const mapped = oldToNew.get(c);
    if (!mapped || path.posix.extname(mapped).toLowerCase() !== '.webm') continue;
    const abs = path.join(landingDir, ...mapped.split('/'));
    return abs;
  }
  return null;
}

async function resolveVideoAbsForPoster($, $video, fileDir, landingDir, fileDirRelPosix, oldToNew) {
  const land = path.resolve(landingDir);
  const src = pickVideoSourceForPoster($, $video);
  if (src && !/^(https?:|\/\/|data:)/i.test(src)) {
    const clean = stripQueryVideo(src).replace(/\\/g, '/');
    const vidAbs = path.resolve(fileDir, clean);
    if (vidAbs.startsWith(land) && await isFile(vidAbs)) return vidAbs;
  }
  const broken = ($video.attr('data-broken-ref') || '').trim();
  const fromBroken = resolveMappedVideoAbs(broken, fileDirRelPosix, landingDir, oldToNew);
  if (fromBroken && await isFile(fromBroken)) return fromBroken;
  if (oldToNew?.size) {
    for (const newP of oldToNew.values()) {
      if (path.posix.extname(newP).toLowerCase() !== '.webm') continue;
      const abs = path.join(landingDir, ...newP.split('/'));
      if (await isFile(abs)) return abs;
    }
  }
  return null;
}

async function posterRefPointsToFile(poster, fileDir, landingDir) {
  if (!poster || /^(https?:|\/\/|data:)/i.test(poster)) return Boolean(poster);
  const clean = stripQueryVideo(poster).replace(/\\/g, '/');
  const abs = path.resolve(fileDir, clean);
  const land = path.resolve(landingDir);
  if (!abs.startsWith(land)) return false;
  return isFile(abs);
}

/**
 * First-frame poster WebP in `images/` for local `<video>` without `poster` (requires ffmpeg + sharp).
 */
export async function ensureVideoPosters({
  landingDir,
  ffmpegAvailable,
  sharp,
  logger,
  oldToNew = null,
  runCmdImpl = runCmd,
  rasterDecodeImpl = openRasterForDecode,
}) {
  if (!ffmpegAvailable || !sharp) return { filesTouched: 0 };
  const htmlFiles = await collectFiles(landingDir, { extensions: ['.html', '.htm'] });
  const imagesDir = path.join(landingDir, 'images');
  await ensureDir(imagesDir);
  const mapping = oldToNew instanceof Map ? oldToNew : (oldToNew ? new Map(oldToNew) : new Map());
  let filesTouched = 0;

  for (const htmlPath of htmlFiles) {
    const raw = await fs.readFile(htmlPath, 'utf8');
    const $ = loadHtml(raw);
    const fileDir = path.dirname(htmlPath);
    const fileDirRelPosix = relPath(landingDir, fileDir).split(path.sep).join('/') || '.';
    let changed = false;
    let videoIndex = 0;

    for (const el of $('video').toArray()) {
      const $v = $(el);
      const poster = ($v.attr('poster') || '').trim();
      if (poster && await posterRefPointsToFile(poster, fileDir, landingDir)) {
        videoIndex++;
        continue;
      }

      let vidAbs = await resolveVideoAbsForPoster($, $v, fileDir, landingDir, fileDirRelPosix, mapping);
      if (!vidAbs) {
        vidAbs = await resolveNumberedVideoAbsByIndex(videoIndex, landingDir, mapping);
      }
      videoIndex++;
      if (!vidAbs) continue;

      const stem = path.basename(vidAbs, path.extname(vidAbs)).replace(/[^A-Za-z0-9_.-]+/g, '_').slice(0, 60);
      const tag = shortHash(vidAbs);
      const tmpPng = path.join(imagesDir, `_poster-tmp-${stem}-${tag}.png`);
      const outWebp = path.join(imagesDir, `poster-${stem}-${tag}.webp`);

      try {
        await runCmdImpl('ffmpeg', ['-y', '-loglevel', 'error', '-i', vidAbs, '-vframes', '1', tmpPng]);
        const buf = await fs.readFile(tmpPng);
        const webpBuf = await rasterDecodeImpl(buf).webp({ quality: 82 }).toBuffer();
        await atomicWriteFile(outWebp, webpBuf);
        await fs.unlink(tmpPng).catch(() => {});

        let relPoster = path.relative(fileDir, outWebp).split(path.sep).join('/');
        if (!relPoster.startsWith('.')) relPoster = `./${relPoster}`;
        $v.attr('poster', relPoster);
        changed = true;
      } catch (err) {
        logger?.warn?.(`video poster: ${relPath(landingDir, vidAbs)}: ${err.message}`);
      }
    }

    if (changed) {
      await atomicWriteFile(htmlPath, renderHtml($));
      filesTouched++;
    }
  }

  return { filesTouched };
}

export class MediaStep extends Step {
  get name() { return 'media'; }
  get order() { return 50; }

  async isEnabled(ctx) {
    return !ctx.flags.skipMedia;
  }

  async run(ctx) {
    const { landingDir } = ctx.paths;
    const { logger, flags } = ctx;
    if (!landingDir) throw new Error('MediaStep: landingDir is not set');

    if (flags.dryRun) {
      logger.info(`[dry-run] skipping media conversion`);
      ctx.stats.media = {
        images: [], videos: [], errors: [], filesTouched: 0, dryRun: true, smallRasterRel: [],
      };
      return;
    }

    const sharp = await loadSharp();
    if (!sharp) ctx.addWarning('media', 'sharp is not installed — skipping raster image conversion');
    const ffmpegAvailable = await hasBinary('ffmpeg');
    if (!ffmpegAvailable) ctx.addWarning('media', 'ffmpeg not found on PATH — skipping video → WebM conversion');

    const mediaCfg = ctx.config?.media || {};
    const smallImageMaxBytes = resolveSmallImageMaxBytes(mediaCfg);
    const preferAvif = mediaCfg.preferAvif === true;
    let rasterNameConflicts = 0;
    const img = await convertImages({
      landingDir,
      sharp,
      smallImageMaxBytes,
      preferAvif,
      onRasterNameConflict: () => { rasterNameConflicts++; },
    });
    const vid = await convertVideos({ landingDir, ffmpegAvailable });
    const imgErrors = [...(img.errors || [])];
    const squeezed = await squeezeImagesTo100kb({
      landingDir,
      sharp,
      errors: imgErrors,
      addWarning: (step, msg) => ctx.addWarning(step, msg),
    });

    const usedInByOld = await collectUsedInByOldPath(
      landingDir,
      img.converted.map((c) => c.from.split(path.sep).join('/')),
    );

    ctx.stats.media = {
      images: img.converted,
      squeeze: squeezed,
      videos: vid.converted,
      errors: [...imgErrors, ...vid.errors || []],
      /** URL rewrites deferred to step `052-update-image-references` (see `image-mapping.json`). */
      filesTouched: 0,
      /** Posters are generated after URL rewrites in step `052-update-image-references`. */
      videoPosterHtmlFilesTouched: 0,
      smallRasterRel: img.smallRasterRel || [],
      imageUsedInByOldPath: Object.fromEntries(usedInByOld),
      rasterNameConflicts,
    };

    const savedImg = img.converted.reduce((s, c) => s + (c.before - c.after), 0);
    const savedVid = vid.converted.reduce((s, c) => s + (c.before - c.after), 0);
    const rasterLabel = preferAvif ? 'AVIF' : 'WebP';
    logger.info(
      `Media: ${img.converted.length} image(s) → ${rasterLabel} (saved ${formatBytes(savedImg)}), ` +
      `${vid.converted.length} video(s) → WebM (saved ${formatBytes(savedVid)})`,
    );
  }
}

export const __test__ = {
  convertImages,
  convertVideos,
  resolveSmallImageMaxBytes,
  SMALL_IMAGE_MAX_BYTES_DEFAULT,
  pickVideoSourceForPoster,
};
