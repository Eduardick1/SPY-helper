/**
 * Unwrap legacy `<picture>` to plain `<img>` (order 51: after MediaStep 50, before CssCleanFontsStep 53).
 * Does not generate width variants (`-w400`/`-w800`/`-w1200`) or wrap rasters in `<picture>`.
 * For each `<picture>` containing exactly one `<img>`, removes `<source>` elements and promotes the `<img>`.
 * Normalizes local raster `src` to converted WebP/AVIF on disk when present.
 * Does not set `loading` — HtmlImageAttrsStep (49) handles lazy/eager.
 *
 * ResourceHintsStep (62) runs later; LCP preload targets the same local `img.src` after this step.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { Step } from '../pipeline/Step.js';
import {
  atomicWriteFile,
  collectFiles,
  isFile,
  relPath,
  safeResolveWithinRoot,
} from '../utils/fs-ext.js';
import { loadHtml, renderHtml } from '../utils/html-parser.js';
import { localRefPathVariants } from '../utils/ref-path-variants.js';

const RASTER_OUT_EXTS = new Set(['.webp', '.avif']);
/** Try alternate extensions when HTML references an output raster (e.g. `.webp`) or unknown ext. */
const RASTER_TRY_EXTS = ['.webp', '.avif', '.png', '.jpg', '.jpeg', '.gif'];
/** Pre-conversion rasters: do not guess `stem.webp` on disk unless `media.images` maps this exact old path. */
const REF_LEGACY_RASTER_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp']);
const MARKER = 'data-spyowl-responsive';

/** Original raster extensions listed in `smallRasterRel` when conversion was skipped (basename alias → `.webp`/`.avif`). */
const SMALL_RASTER_SOURCE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp']);

function toPosixPath(p) {
  return String(p || '').split(path.sep).join('/');
}

/**
 * Landing-relative path candidates for an `img[src]` path fragment (mirrors 052 `landingRelCandidatesForRef`).
 */
export function landingRelCandidatesForImgSrc(pathPart, fileDirRelPosix) {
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
  return out;
}

/**
 * Map `from` → `to` for `ctx.stats.media.images` rows (posix landing-relative).
 */
export function buildMediaConversionMap(mediaImages) {
  const map = new Map();
  const rows = Array.isArray(mediaImages) ? mediaImages : [];
  for (const row of rows) {
    if (!row || row.from == null || row.to == null) continue;
    const from = toPosixPath(row.from);
    const to = toPosixPath(row.to);
    if (from && to) map.set(from, to);
  }
  return map;
}

/**
 * Normalize landing-relative paths from `ctx.stats.media.smallRasterRel` for lookups.
 * Entries are landing-relative posix paths of **skipped sources** (e.g. `images/a.png`). Also adds the same
 * basename with `.webp` / `.avif` so lookups still match legacy stats shape.
 */
export function normalizeSmallRasterRelSet(smallRasterRel) {
  if (!smallRasterRel) return new Set();
  const arr = Array.isArray(smallRasterRel) ? smallRasterRel : [...smallRasterRel];
  const out = new Set();
  for (const r of arr) {
    const norm = String(r).split(path.sep).join('/');
    out.add(norm);
    const ext = path.posix.extname(norm).toLowerCase();
    if (!SMALL_RASTER_SOURCE_EXTS.has(ext)) continue;
    const stem = path.posix.basename(norm, ext);
    const dir = path.posix.dirname(norm);
    const base = dir === '.' || dir === '' ? stem : `${dir}/${stem}`;
    out.add(`${base}.webp`);
    out.add(`${base}.avif`);
  }
  return out;
}

/**
 * Paths that must skip variant-style rewrites. Starts from {@link normalizeSmallRasterRelSet}, then removes
 * any `to` path that is a real MediaStep output so a tiny `4.jpg` does not block normalization for `4.webp`.
 *
 * @param {string[]|unknown} smallRasterRel
 * @param {{ from?: string, to?: string }[]} [mediaImages]
 * @returns {Set<string>}
 */
export function buildResponsiveSmallSkipSet(smallRasterRel, mediaImages = []) {
  const set = normalizeSmallRasterRelSet(smallRasterRel);
  const rows = Array.isArray(mediaImages) ? mediaImages : [];
  for (const row of rows) {
    if (!row || row.to == null) continue;
    const t = toPosixPath(String(row.to));
    if (t) set.delete(t);
  }
  return set;
}

/**
 * Resolve a local raster referenced by `img[src]` to an on-disk file under `landingDir`.
 * For legacy extensions (`.png`/`.jpg`/…), follows `mediaImages` conversion rows before any `stem.webp` guess
 * so `3.png` never binds to `3.webp` produced from a different source (`3.jpg`).
 */
export async function resolveRasterAbsForImg(
  landingDir,
  fileDir,
  cleanedSrc,
  smallRasterRelSet,
  { mediaImages } = {},
) {
  const baseClean = stripQueryHash(cleanedSrc.trim()).replace(/\\/g, '/');
  const baseVariants = localRefPathVariants(baseClean);
  const decodedBase = baseVariants.find((v) => /[.][^/]+$/.test(path.posix.basename(v))) || baseClean;
  const tryRelPaths = [];
  const seen = new Set();
  const push = (rel) => {
    if (!seen.has(rel)) {
      seen.add(rel);
      tryRelPaths.push(rel);
    }
  };
  for (const variant of baseVariants) push(variant);

  const ext = path.posix.extname(decodedBase).toLowerCase();
  const stem = path.posix.basename(decodedBase, ext);
  const dir = path.posix.dirname(decodedBase);
  const fileDirRelPosix = toPosixPath(relPath(landingDir, fileDir)) || '.';
  const mediaMap = buildMediaConversionMap(mediaImages);

  for (const cand of landingRelCandidatesForImgSrc(baseClean, fileDirRelPosix)) {
    const mapped = mediaMap.get(cand);
    if (mapped) push(mapped);
  }

  if (!REF_LEGACY_RASTER_EXTS.has(ext)) {
    for (const alt of RASTER_TRY_EXTS) {
      const rel = dir === '.' || dir === ''
        ? `${stem}${alt}`
        : `${dir}/${stem}${alt}`;
      push(rel);
    }
  }

  for (const rel of tryRelPaths) {
    const abs = safeResolveWithinRoot(landingDir, fileDir, rel);
    if (!abs) continue;
    if (!(await isFile(abs))) continue;
    const e = path.extname(abs).toLowerCase();
    const relLanding = relPath(landingDir, abs).split(path.sep).join('/');
    if (RASTER_OUT_EXTS.has(e)) return { abs, ext: e };
    if (
      smallRasterRelSet?.size &&
      SMALL_RASTER_SOURCE_EXTS.has(e) &&
      smallRasterRelSet.has(relLanding)
    ) {
      return { abs, ext: e };
    }
  }
  return null;
}

/**
 * When `<img>` lives inside a `<picture>`, return that `<picture>` only if it contains exactly one `<img>`.
 */
export function findPictureToUnwrap($, imgEl) {
  const $img = $(imgEl);
  const $pic = $img.closest('picture');
  if (!$pic.length) return null;
  if ($pic.find('img').length !== 1) return null;
  return $pic;
}

/** @deprecated Use {@link findPictureToUnwrap} — kept for tests migrating from legacy name. */
export function findUnmarkedPictureToReplace($, imgEl) {
  const $pic = findPictureToUnwrap($, imgEl);
  if (!$pic || !$pic.length) return null;
  if ($pic.attr(MARKER) === '1') return null;
  return $pic;
}

function stripQueryHash(src) {
  const q = src.indexOf('?');
  const h = src.indexOf('#');
  let cut = Infinity;
  if (q !== -1) cut = Math.min(cut, q);
  if (h !== -1) cut = Math.min(cut, h);
  return Number.isFinite(cut) ? src.slice(0, cut) : src;
}

function isRemoteOrData(src) {
  return /^(?:https?:|data:|mailto:|tel:|javascript:|about:|blob:)/i.test(src) || src.startsWith('//');
}

/**
 * URL for `chosenAbs` in the same form as the original `src` (root-relative, `./`, or plain relative).
 */
export function formatImgHrefLikeOriginal(originalCleaned, landingDir, fileDir, chosenAbs) {
  const clean = originalCleaned.trim().replace(/\\/g, '/');
  const relLanding = relPath(landingDir, chosenAbs).split(path.sep).join('/');
  if (relLanding.startsWith('..')) return null;
  if (clean.startsWith('/')) return `/${relLanding}`;
  const relFile = path.relative(fileDir, chosenAbs).split(path.sep).join('/');
  if (clean.startsWith('./')) {
    return relFile.startsWith('.') ? relFile : `./${relFile}`;
  }
  return relFile;
}

/**
 * Preserves existing `width`/`height` on `<img>` when present in source HTML.
 *
 * @param {import('cheerio').Cheerio} $img Cheerio wrapper for the `<img>` element
 * @param {string} [_absPath] Unused; kept for call-site compatibility
 */
export async function applyIntrinsicDimensionsFromRaster(_$img, _absPath) {
  // no-op: keep author-specified dimensions
}

export class ResponsiveSrcsetStep extends Step {
  get name() { return 'picture-to-img'; }
  get order() { return 51; }

  async isEnabled(ctx) {
    return !ctx.flags.skipMedia;
  }

  async run(ctx) {
    const { landingDir } = ctx.paths;
    const { logger, flags } = ctx;
    if (!landingDir) throw new Error('ResponsiveSrcsetStep: landingDir is not set');

    if (flags.dryRun) {
      logger.info('[dry-run] skipping picture-to-img unwrap');
      ctx.stats.pictureToImg = { dryRun: true };
      return;
    }

    const smallRasterRel = ctx.stats?.media?.smallRasterRel || [];

    const htmlStats = await this.rewriteHtmlImages({
      landingDir,
      smallRasterRel,
      mediaImages: ctx.stats?.media?.images || [],
    });

    ctx.stats.pictureToImg = {
      htmlFilesTouched: htmlStats.filesTouched,
      imgsUpdated: htmlStats.imgsUpdated,
      picturesUnwrapped: htmlStats.picturesUnwrapped,
    };

    logger.info(
      `Picture-to-img: ${htmlStats.picturesUnwrapped} <picture> unwrap(s), ` +
      `${htmlStats.imgsUpdated} <img> update(s) in ${htmlStats.filesTouched} HTML file(s)`,
    );
  }

  async rewriteHtmlImages({
    landingDir,
    smallRasterRel = [],
    mediaImages = [],
  }) {
    const htmlFiles = await collectFiles(landingDir, {
      extensions: ['.html', '.htm'],
      excludeDirs: ['node_modules', '.git', '__MACOSX'],
    });

    let filesTouched = 0;
    let imgsUpdated = 0;
    let picturesUnwrapped = 0;
    const smallSet = buildResponsiveSmallSkipSet(smallRasterRel, mediaImages);

    for (const file of htmlFiles) {
      const raw = await fs.readFile(file, 'utf8');
      const $ = loadHtml(raw);
      const fileDir = path.dirname(file);
      let changed = false;

      const imgs = $('img').toArray();
      for (const el of imgs) {
        const img = $(el);

        const srcRaw = (img.attr('src') || '').trim();
        if (!srcRaw || isRemoteOrData(srcRaw)) continue;

        const cleaned = stripQueryHash(srcRaw).replace(/\\/g, '/');
        const lower = cleaned.toLowerCase();
        if (lower.endsWith('.svg')) continue;

        const resolved = await resolveRasterAbsForImg(landingDir, fileDir, cleaned, smallSet, {
          mediaImages,
        });

        const $picture = findPictureToUnwrap($, el);
        const unwrapped = Boolean($picture && $picture.length);
        if (unwrapped) {
          $picture.replaceWith(img);
          picturesUnwrapped++;
        }

        if (!resolved) {
          if (unwrapped) {
            img.removeAttr('srcset');
            img.removeAttr('sizes');
            img.removeAttr(MARKER);
            changed = true;
            imgsUpdated++;
          }
          continue;
        }
        const { abs } = resolved;

        const newSrc = formatImgHrefLikeOriginal(cleaned, landingDir, fileDir, abs);
        if (!newSrc) {
          if (unwrapped) {
            changed = true;
            imgsUpdated++;
          }
          continue;
        }

        const srcChanged = newSrc !== srcRaw;
        if (srcChanged) img.attr('src', newSrc);

        const hadSrcset = img.attr('srcset') != null;
        const hadSizes = img.attr('sizes') != null;
        const hadMarker = img.attr(MARKER) != null;
        const hadWidth = img.attr('width') != null;
        const hadHeight = img.attr('height') != null;

        img.removeAttr('srcset');
        img.removeAttr('sizes');
        img.removeAttr(MARKER);
        await applyIntrinsicDimensionsFromRaster(img, abs);

        if (srcChanged || hadSrcset || hadSizes || hadMarker || hadWidth || hadHeight || unwrapped) {
          changed = true;
          imgsUpdated++;
        }
      }

      if (changed) {
        await atomicWriteFile(file, renderHtml($));
        filesTouched++;
      }
    }

    return { filesTouched, imgsUpdated, picturesUnwrapped };
  }
}

export const __test__ = {
  formatImgHrefLikeOriginal,
  applyIntrinsicDimensionsFromRaster,
  stripQueryHash,
  isRemoteOrData,
  findPictureToUnwrap,
  findUnmarkedPictureToReplace,
  normalizeSmallRasterRelSet,
  buildResponsiveSmallSkipSet,
  resolveRasterAbsForImg,
  buildMediaConversionMap,
  landingRelCandidatesForImgSrc,
};
