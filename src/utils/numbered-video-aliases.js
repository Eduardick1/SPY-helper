import fs from 'node:fs/promises';
import path from 'node:path';
import { collectFiles, isFile } from './fs-ext.js';
import { loadHtml } from './html-parser.js';
import { localRefPathVariants } from './ref-path-variants.js';

const IGNORE_DIRS = ['node_modules', '.git', '__MACOSX'];
const VIDEO_EXT = new Set(['.mp4', '.webm', '.mov', '.m4v', '.ogv', '.mkv']);
const NUMBERED_VIDEO_RE = /^(\d+)\.(mp4|webm|mov|m4v|ogv|mkv)$/i;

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

function isRemoteRef(ref) {
  const s = String(ref || '').trim();
  return /^(?:https?:|data:|\/\/)/i.test(s);
}

function landingRelFromRef(ref, fileDirRelPosix) {
  const clean = stripQueryHash(String(ref).trim()).replace(/\\/g, '/');
  const isAbsolute = clean.startsWith('/');
  const withoutLeading = clean.replace(/^\//, '');
  if (isAbsolute) return withoutLeading;
  if (fileDirRelPosix && fileDirRelPosix !== '.') {
    return path.posix.normalize(`${fileDirRelPosix}/${withoutLeading}`);
  }
  return path.posix.normalize(withoutLeading);
}

async function landingRelExists(landingDir, landingRel) {
  const abs = path.join(landingDir, ...landingRel.split('/'));
  return isFile(abs);
}

async function anyVariantExists(landingDir, ref, fileDirRelPosix) {
  const stripped = stripQueryHash(String(ref).trim()).replace(/\\/g, '/');
  const primary = landingRelFromRef(ref, fileDirRelPosix);
  if (await landingRelExists(landingDir, primary)) return true;
  for (const variant of localRefPathVariants(stripped)) {
    const rel = landingRelFromRef(variant, fileDirRelPosix);
    if (await landingRelExists(landingDir, rel)) return true;
  }
  return false;
}

/**
 * Landing-relative numbered video assets (`1.mp4`, `2.webm`, …) sorted by index.
 */
function numberedVideoScore(ext) {
  if (ext === '.webm') return 3;
  if (ext === '.mp4') return 2;
  return 1;
}

/** One landing-relative asset per index; prefers `.webm` over `.mp4` when both exist. */
export async function findNumberedVideoAssets(landingDir) {
  const files = await collectFiles(landingDir, { excludeDirs: IGNORE_DIRS });
  const byN = new Map();
  for (const abs of files) {
    const rel = toPosix(path.relative(landingDir, abs));
    const base = path.basename(rel);
    const m = NUMBERED_VIDEO_RE.exec(base);
    if (!m) continue;
    const ext = path.extname(base).toLowerCase();
    if (!VIDEO_EXT.has(ext)) continue;
    const n = Number(m[1]);
    const row = { n, rel, ext };
    const prev = byN.get(n);
    if (!prev || numberedVideoScore(ext) > numberedVideoScore(prev.ext)) {
      byN.set(n, row);
    }
  }
  return [...byN.values()].sort((a, b) => a.n - b.n);
}

/**
 * Local video refs from `<video>` elements in document order (src or first source[src]).
 */
export function collectVideoRefsInDocumentOrder($, fileDirRelPosix) {
  const refs = [];
  for (const el of $('video').toArray()) {
    const $v = $(el);
    let ref = ($v.attr('src') || '').trim();
    if (!ref || isRemoteRef(ref)) {
      ref = '';
      for (const sourceEl of $v.find('source[src]').toArray()) {
        const s = ($(sourceEl).attr('src') || '').trim();
        if (s && !isRemoteRef(s)) {
          ref = s;
          break;
        }
      }
    }
    if (!ref) continue;
    refs.push({
      token: ref,
      landingRel: landingRelFromRef(ref, fileDirRelPosix),
    });
  }
  return refs;
}

/**
 * When HTML names `main.mp4` but scrape left `1.mp4`…`N.mp4`, pair by `<video>` order.
 *
 * @param {string} landingDir
 * @param {{ from: string, to: string }[]} convertedVideos rows from media step
 * @param {string[]} [htmlFiles] optional pre-collected html paths
 * @returns {Promise<{ oldPath: string, newPath: string }[]>}
 */
export async function buildNumberedVideoAliasMappings(landingDir, convertedVideos, htmlFiles = null) {
  const numbered = await findNumberedVideoAssets(landingDir);
  if (!numbered.length) return [];

  const convertedByFrom = new Map(
    (convertedVideos || []).map((row) => [toPosix(row.from), toPosix(row.to)]),
  );

  const pages = htmlFiles || await collectFiles(landingDir, {
    extensions: ['.html', '.htm'],
    excludeDirs: IGNORE_DIRS,
  });

  const aliasByOld = new Map();

  for (const htmlAbs of pages) {
    const raw = await fs.readFile(htmlAbs, 'utf8');
    const $ = loadHtml(raw);
    const fileDirRelPosix = toPosix(path.relative(landingDir, path.dirname(htmlAbs))) || '.';
    const refs = collectVideoRefsInDocumentOrder($, fileDirRelPosix);

    for (let i = 0; i < refs.length && i < numbered.length; i++) {
      const { token, landingRel } = refs[i];
      if (await anyVariantExists(landingDir, token, fileDirRelPosix)) continue;

      const numberedRel = numbered[i].rel;
      const mappedTo = convertedByFrom.get(numberedRel)
        || numberedRel.replace(/\.[^.]+$/i, '.webm');
      if (!mappedTo || aliasByOld.has(landingRel)) continue;
      if (!(await landingRelExists(landingDir, mappedTo))) continue;

      aliasByOld.set(landingRel, mappedTo);
    }
  }

  return [...aliasByOld.entries()].map(([oldPath, newPath]) => ({ oldPath, newPath }));
}

/**
 * Resolve playable file for the Nth `<video>` via numbered scrape assets (`1.mp4` → `1.webm`).
 */
export async function resolveNumberedVideoAbsByIndex(videoIndex, landingDir, oldToNew) {
  const numbered = await findNumberedVideoAssets(landingDir);
  if (videoIndex < 0 || videoIndex >= numbered.length) return null;

  const numberedRel = numbered[videoIndex].rel;
  const mappedRel = (oldToNew instanceof Map ? oldToNew.get(numberedRel) : null)
    || numberedRel.replace(/\.[^.]+$/i, '.webm');
  const abs = path.join(landingDir, ...mappedRel.split('/'));
  if (await isFile(abs)) return abs;

  const mp4Abs = path.join(landingDir, ...numberedRel.split('/'));
  if (await isFile(mp4Abs)) return mp4Abs;
  return null;
}

export const __test__ = {
  landingRelFromRef,
  collectVideoRefsInDocumentOrder,
  NUMBERED_VIDEO_RE,
};
