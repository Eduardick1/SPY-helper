import fs from 'node:fs/promises';
import path from 'node:path';
import { Step } from '../pipeline/Step.js';
import { loadHtml, renderHtml } from '../utils/html-parser.js';
import {
  atomicWriteFile,
  collectFiles,
  isFile,
  safeResolveWithinRoot,
} from '../utils/fs-ext.js';
import { localRefPathVariants } from '../utils/ref-path-variants.js';

const IGNORE_DIRS = ['node_modules', '.git', '__MACOSX'];

function toPosix(p) {
  return p.split(path.sep).join('/');
}

/** Is `ref` an absolute URL / scheme / anchor-only — i.e. not a local file ref? */
function isSkippable(ref) {
  if (!ref) return true;
  const s = String(ref).trim();
  if (!s) return true;
  if (s.startsWith('#')) return true;
  if (s.startsWith('//')) return true;
  if (s.startsWith('data:')) return true;
  if (s.startsWith('mailto:') || s.startsWith('tel:') || s.startsWith('javascript:')) return true;
  if (/^https?:\/\//i.test(s)) return true;
  return false;
}

function stripQueryHash(s) {
  const q = s.indexOf('?');
  const h = s.indexOf('#');
  let cut = Infinity;
  if (q !== -1) cut = Math.min(cut, q);
  if (h !== -1) cut = Math.min(cut, h);
  return Number.isFinite(cut) ? s.slice(0, cut) : s;
}

function splitQueryHash(s) {
  const q = s.indexOf('?');
  const h = s.indexOf('#');
  let cut = Infinity;
  if (q !== -1) cut = Math.min(cut, q);
  if (h !== -1) cut = Math.min(cut, h);
  if (!Number.isFinite(cut)) return { path: s, tail: '' };
  return { path: s.slice(0, cut), tail: s.slice(cut) };
}

/**
 * Build an index of existing landing assets:
 *   - byLowerBasename:   'xyz.png'     -> [ landing-rel posix, ... ]
 *   - byLowerStem:       'xyz'         -> [ landing-rel posix, ... ]
 *
 * `byLowerStem` helps collapse variants like `XYZ.PNG_1.webp` → `XYZ.PNG`.
 */
async function buildAssetIndex(landingDir) {
  const files = await collectFiles(landingDir, { excludeDirs: IGNORE_DIRS });
  const byLowerBasename = new Map();
  const byLowerStem = new Map();
  for (const abs of files) {
    const rel = toPosix(path.relative(landingDir, abs));
    const base = path.basename(rel);
    const key = base.toLowerCase();
    if (!byLowerBasename.has(key)) byLowerBasename.set(key, []);
    byLowerBasename.get(key).push(rel);

    const stem = base.replace(/\.[^.]+$/, '').toLowerCase();
    if (stem) {
      if (!byLowerStem.has(stem)) byLowerStem.set(stem, []);
      byLowerStem.get(stem).push(rel);
    }
  }
  return { byLowerBasename, byLowerStem };
}

/**
 * Resolve a ref (relative to fileDir) into an absolute path.
 * Absolute `/foo` paths resolve from `landingDir`.
 */
function resolveLocal(landingDir, fileDir, ref) {
  const cleanRaw = stripQueryHash(String(ref).trim()).replace(/\\/g, '/');
  if (!cleanRaw) return null;
  return safeResolveWithinRoot(landingDir, fileDir, cleanRaw);
}

function resolveLocalCandidates(landingDir, fileDir, ref) {
  const cleanRaw = stripQueryHash(String(ref).trim()).replace(/\\/g, '/');
  const candidates = localRefPathVariants(cleanRaw);
  const out = [];
  const seen = new Set();
  for (const candidate of candidates) {
    const abs = safeResolveWithinRoot(landingDir, fileDir, candidate);
    if (!abs || seen.has(abs)) continue;
    seen.add(abs);
    out.push({ abs, candidate });
  }
  return out;
}

const RASTER_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp']);

function extOfLcLower(basenameLc) {
  const i = basenameLc.lastIndexOf('.');
  return i > 0 ? basenameLc.slice(i) : '';
}

/** Allowed replacement extensions for a raster ref — never cross png ↔ jpg. */
function allowedRasterTargets(origExtLc) {
  const s = new Set([origExtLc, '.webp', '.avif']);
  if (origExtLc === '.jpg') s.add('.jpeg');
  if (origExtLc === '.jpeg') s.add('.jpg');
  return s;
}

/** Require a single filesystem hit; multiple files with the same basename → ambiguous. */
function pickUniqueBasenameHit(lowerKey, index) {
  const hits = index.byLowerBasename.get(lowerKey);
  if (!hits?.length) return null;
  if (hits.length > 1) return null;
  return hits[0];
}

function tryStemFiltered(index, stem, allowedExtSet) {
  const hits = index.byLowerStem.get(stem);
  if (!hits?.length) return null;
  const filtered = hits.filter(rel => {
    const base = path.basename(rel).toLowerCase();
    return allowedExtSet.has(extOfLcLower(base));
  });
  if (filtered.length !== 1) return null;
  return filtered[0];
}

/**
 * Pick a replacement basename for `basename` — tries common `_N` suffix patterns,
 * prefers same raster extension, then `.webp`/`.avif`, and never substitutes
 * png ↔ jpg. Returns landing-rel POSIX path or null.
 */
function findReplacement(basename, index) {
  const lc = basename.toLowerCase();
  const origExt = extOfLcLower(lc);
  const stem = origExt ? lc.slice(0, lc.length - origExt.length) : lc;
  const stem2 = stem.replace(/_\d+$/, '');
  const isRaster = RASTER_EXT.has(origExt);

  if (isRaster) {
    const allowed = allowedRasterTargets(origExt);
    const basenameKeys = [];
    const seenKeys = new Set();
    const pushKey = k => {
      if (!k || seenKeys.has(k)) return;
      seenKeys.add(k);
      basenameKeys.push(k);
    };

    pushKey(lc);
    const m = lc.match(/^(.+?)_\d+(\.[^.]+)?$/);
    if (m) {
      pushKey(m[1]);
      const extPart = (m[2] || '').toLowerCase();
      if (extPart && allowed.has(extPart)) pushKey(m[1] + extPart);
    }
    if (stem2 !== stem) pushKey(stem2 + origExt);

    for (const k of basenameKeys) {
      if (!allowed.has(extOfLcLower(k))) continue;
      const hit = pickUniqueBasenameHit(k, index);
      if (hit) return hit;
    }

    for (const convExt of ['.webp', '.avif']) {
      if (!allowed.has(convExt)) continue;
      for (const st of [stem, stem2]) {
        if (!st) continue;
        const hit = pickUniqueBasenameHit(st + convExt, index);
        if (hit) return hit;
      }
    }

    for (const st of [stem, stem2]) {
      if (!st) continue;
      const hit = tryStemFiltered(index, st, allowed);
      if (hit) return hit;
    }
    return null;
  }

  // Non-raster: exact / `_N` / common extension swaps, unique basename only.
  const tried = new Set();
  const attempts = [];
  const push = a => {
    if (!a || tried.has(a)) return;
    tried.add(a);
    attempts.push(a);
  };

  push(lc);
  const m2 = lc.match(/^(.+?)_\d+(\.[^.]+)?$/);
  if (m2) {
    push(m2[1]);
    push(m2[1] + (m2[2] || ''));
  }
  const lastDot = lc.lastIndexOf('.');
  const stemN = lastDot > 0 ? lc.slice(0, lastDot) : lc;
  for (const ext of ['.webp', '.png', '.jpg', '.jpeg', '.gif', '.svg']) {
    push(stemN + ext);
  }
  const stemN2 = stemN.replace(/_\d+$/, '');
  if (stemN2 !== stemN) {
    for (const ext of ['.webp', '.png', '.jpg', '.jpeg', '.gif', '.svg', '']) {
      push(stemN2 + ext);
    }
  }

  for (const a of attempts) {
    const hit = pickUniqueBasenameHit(a, index);
    if (hit) return hit;
  }
  for (const s of [stemN, stemN2]) {
    if (!s) continue;
    const hits = index.byLowerStem.get(s);
    if (hits && hits.length === 1) return hits[0];
  }
  return null;
}

function parseSrcset(value) {
  if (!value) return [];
  return value.split(',').map(p => p.trim()).filter(Boolean).map(part => {
    const space = part.search(/\s/);
    if (space === -1) return { url: part, suffix: '' };
    return { url: part.slice(0, space), suffix: part.slice(space) };
  });
}

function serializeSrcset(items) {
  return items.map(i => i.suffix ? `${i.url}${i.suffix}` : i.url).join(', ');
}

const DEFERRED_MEDIA_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp', '.svg',
  '.mp4', '.webm', '.mov', '.m4v', '.ogv', '.mkv',
  '.mp3', '.wav', '.ogg', '.aac', '.m4a',
]);

const LOCAL_VIDEO_EXT = new Set(['.mp4', '.webm', '.mov', '.m4v', '.ogv', '.mkv']);

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Keep unresolved traversal media refs so later mapping/media steps can
 * canonicalize them (e.g. `%2E%2E%2Fupload/...` -> `video/...` or `images/...`).
 */
function shouldDeferTraversalMediaRef(refPath) {
  const raw = String(refPath || '').trim().replace(/\\/g, '/');
  if (!raw) return false;
  const decoded = safeDecodeURIComponent(raw).replace(/\\/g, '/');
  if (decoded.startsWith('/')) return false;
  if (!/(?:^|\/)\.\.(?:\/|$)/.test(decoded)) return false;
  const ext = path.extname(decoded).toLowerCase();
  return DEFERRED_MEDIA_EXT.has(ext);
}

/** Unresolved local video refs are repaired in step 052 after MediaStep conversion. */
function shouldDeferUnresolvedLocalVideoRef(refPath) {
  const ext = path.extname(stripQueryHash(String(refPath || '').replace(/\\/g, '/'))).toLowerCase();
  return LOCAL_VIDEO_EXT.has(ext);
}

/** Missing poster files may appear after image conversion in step 052. */
function shouldDeferUnresolvedVideoPosterRef(refPath) {
  const ext = path.extname(stripQueryHash(String(refPath || '').replace(/\\/g, '/'))).toLowerCase();
  return RASTER_EXT.has(ext) || ext === '.svg';
}

async function resolveRefToFix(ref, landingDir, fileDir, index, options = {}) {
  const { path: cleanPath, tail } = splitQueryHash(String(ref).trim().replace(/\\/g, '/'));
  if (!cleanPath) return { action: 'keep' };

  const candidates = resolveLocalCandidates(landingDir, fileDir, cleanPath);
  if (!candidates.length) {
    const abs = resolveLocal(landingDir, fileDir, cleanPath);
    if (!abs) return { action: 'keep' };
    if (await isFile(abs)) return { action: 'keep' };
  } else {
    for (const { abs } of candidates) {
      if (await isFile(abs)) return { action: 'keep' };
    }
  }

  if (shouldDeferUnresolvedLocalVideoRef(cleanPath)) {
    return { action: 'keep' };
  }

  if (options.deferUnresolvedPoster && shouldDeferUnresolvedVideoPosterRef(cleanPath)) {
    return { action: 'keep' };
  }

  let repl = null;
  const baseCandidates = localRefPathVariants(cleanPath).map((p) => path.basename(p));
  for (const base of baseCandidates) {
    repl = findReplacement(base, index);
    if (repl) break;
  }
  if (repl) {
    const targetAbs = path.join(landingDir, repl);
    let rewritten = path.relative(fileDir, targetAbs).split(path.sep).join('/');
    if (!rewritten) rewritten = repl;
    return { action: 'replace', newRef: rewritten + tail };
  }

  if (shouldDeferTraversalMediaRef(cleanPath)) {
    return { action: 'keep' };
  }

  return { action: 'drop' };
}

export class FixBrokenRefsStep extends Step {
  get name() { return 'fix-broken-refs'; }
  get order() { return 47; }

  async run(ctx) {
    const { landingDir } = ctx.paths;
    const { logger, flags } = ctx;
    if (!landingDir) throw new Error('FixBrokenRefsStep: landingDir is not set');

    if (flags.dryRun) {
      logger.info(`[dry-run] skipping fix-broken-refs`);
      ctx.stats.fixBrokenRefs = {
        totalRefs: 0, fixed: 0, dropped: 0, stillBroken: 0, filesTouched: 0, dryRun: true,
      };
      return;
    }

    const index = await buildAssetIndex(landingDir);
    const htmlFiles = await collectFiles(landingDir, {
      extensions: ['.html', '.htm'],
      excludeDirs: IGNORE_DIRS,
    });

    let totalRefs = 0;
    let fixed = 0;
    let dropped = 0;
    let stillBroken = 0;
    let filesTouched = 0;

    for (const file of htmlFiles) {
      const raw = await fs.readFile(file, 'utf8');
      const $ = loadHtml(raw);
      const fileDir = path.dirname(file);
      let changed = false;

      // Simple single-value attributes.
      const simple = [
        { sel: 'img[src]',    attr: 'src' },
        { sel: 'img[data-src]', attr: 'data-src' },
        { sel: 'source[src]', attr: 'src' },
        { sel: 'video[src]',  attr: 'src' },
        { sel: 'video[poster]', attr: 'poster' },
        { sel: 'audio[src]',  attr: 'src' },
        { sel: 'script[src]', attr: 'src' },
        { sel: 'link[href]',  attr: 'href' },
        { sel: 'iframe[src]', attr: 'src' },
      ];

      for (const { sel, attr } of simple) {
        const els = $(sel).toArray();
        for (const el of els) {
          const ref = $(el).attr(attr);
          if (!ref || isSkippable(ref)) continue;
          totalRefs++;
          const deferPoster = sel === 'video[poster]';
          const res = await resolveRefToFix(ref, landingDir, fileDir, index, { deferUnresolvedPoster: deferPoster });
          if (res.action === 'keep') continue;
          if (res.action === 'replace') {
            $(el).attr(attr, res.newRef);
            fixed++;
            changed = true;
            continue;
          }
          // drop
          const tag = (el.tagName || '').toLowerCase();
          if (tag === 'source') {
            // Preserve traversal / deferred video source refs for step 052 mapping rewrites.
            if (shouldDeferTraversalMediaRef(ref) || shouldDeferUnresolvedLocalVideoRef(ref)) continue;
            $(el).remove();
            dropped++;
            changed = true;
          } else if (tag === 'img') {
            // Keep element but null out the broken src and mark for diagnostics.
            $(el).attr('data-broken-src', ref);
            $(el).removeAttr(attr);
            dropped++;
            stillBroken++;
            changed = true;
          } else if (tag === 'link' || tag === 'script' || tag === 'iframe') {
            $(el).remove();
            dropped++;
            changed = true;
          } else {
            $(el).attr('data-broken-ref', ref);
            $(el).removeAttr(attr);
            stillBroken++;
            changed = true;
          }
        }
      }

      // srcset on <img>/<source>.
      const srcsetSelectors = [
        { sel: 'img[srcset]',    attr: 'srcset' },
        { sel: 'source[srcset]', attr: 'srcset' },
      ];
      for (const { sel, attr } of srcsetSelectors) {
        const els = $(sel).toArray();
        for (const el of els) {
          const raw = $(el).attr(attr) || '';
          const items = parseSrcset(raw);
          if (!items.length) continue;
          const kept = [];
          let itemsChanged = false;
          for (const it of items) {
            if (isSkippable(it.url)) { kept.push(it); continue; }
            totalRefs++;
            const res = await resolveRefToFix(it.url, landingDir, fileDir, index);
            if (res.action === 'keep') { kept.push(it); continue; }
            if (res.action === 'replace') {
              kept.push({ url: res.newRef, suffix: it.suffix });
              fixed++;
              itemsChanged = true;
              continue;
            }
            // drop
            dropped++;
            itemsChanged = true;
          }
          if (itemsChanged) {
            if (kept.length) {
              $(el).attr(attr, serializeSrcset(kept));
            } else {
              const tag = (el.tagName || '').toLowerCase();
              const srcAttr = ($(el).attr('src') || '').trim();
              // Bogus/empty srcset must not remove a <source> that still has src (e.g. bill.mp4 + srcset="./images/").
              if (tag === 'source' && srcAttr) {
                $(el).removeAttr(attr);
              } else if (tag === 'source') {
                $(el).remove();
              } else {
                $(el).removeAttr(attr);
              }
            }
            changed = true;
          }
        }
      }

      if (changed) {
        await atomicWriteFile(file, renderHtml($));
        filesTouched++;
      }
    }

    if (stillBroken > 0) {
      ctx.addWarning(
        'fixBrokenRefs',
        `${stillBroken} broken local reference(s) could not be repaired (see data-broken-src on elements)`,
      );
    }

    ctx.stats.fixBrokenRefs = {
      totalRefs,
      fixed,
      dropped,
      stillBroken,
      filesTouched,
    };
    logger.info(
      `fix-broken-refs: total=${totalRefs}, fixed=${fixed}, dropped=${dropped}, stillBroken=${stillBroken}, files=${filesTouched}`,
    );
  }
}

export const __test__ = {
  findReplacement,
  parseSrcset,
  serializeSrcset,
  buildAssetIndex,
  shouldDeferUnresolvedLocalVideoRef,
  shouldDeferUnresolvedVideoPosterRef,
};
