import fs from 'node:fs/promises';
import path from 'node:path';
import { Step } from '../pipeline/Step.js';
import {
  atomicWriteFile,
  collectFiles,
  ensureDir,
  exists,
} from '../utils/fs-ext.js';
import { loadHtml, renderHtml } from '../utils/html-parser.js';
import { extToKind } from '../utils/url-ext.js';

const TARGET_FOLDERS = ['css', 'js', 'images', 'fonts', 'video'];
const KEEP_AT_ROOT = new Set(['index.html', 'index.htm', 'robots.txt', 'sitemap.xml', 'favicon.ico', 'manifest.webmanifest', 'site.webmanifest', '.htaccess']);
const IGNORE_DIRS = new Set(['node_modules', '.git']);

function kindToFolder(kind) {
  const map = { css: 'css', js: 'js', img: 'images', fonts: 'fonts', video: 'video' };
  return map[kind] || null;
}

function classifyFile(absPath) {
  const ext = path.extname(absPath).toLowerCase();
  const base = path.basename(absPath).toLowerCase();
  if (base === 'index.html' || base === 'index.htm') return { kind: 'root-html', folder: null };
  if (ext === '.html' || ext === '.htm') return { kind: 'root-html', folder: null };
  if (KEEP_AT_ROOT.has(base)) return { kind: 'root-other', folder: null };
  const kind = extToKind(ext);
  const folder = kindToFolder(kind);
  if (folder) return { kind, folder };
  return { kind: 'other', folder: null };
}

/**
 * Produce the planned new POSIX-relative path for `absPath`.
 * Ensures no collisions by appending a numeric suffix if needed.
 */
function planTargetPath(absPath, landingDir, folder, usedNames) {
  const base = path.basename(absPath);
  const stem = base.replace(/\.[^.]+$/, '');
  const ext = path.extname(base);
  let candidate = base;
  let i = 1;
  while (usedNames.has(`${folder}/${candidate}`)) {
    candidate = `${stem}-${i}${ext}`;
    i++;
  }
  usedNames.add(`${folder}/${candidate}`);
  return `${folder}/${candidate}`;
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

/**
 * Collect landing files, skipping the target folders themselves (they already
 * live where they should) and backup sibling folders (landingDir is already
 * a project-specific subfolder, so sibling Original_<name>/ is outside).
 */
async function collectCandidateFiles(landingDir) {
  const all = await collectFiles(landingDir, { excludeDirs: [...IGNORE_DIRS] });
  return all;
}

/**
 * Update every local path reference in HTML/CSS/JS files.
 *
 * mapping: Map<oldRelPosix, newRelPosix>  — landing-relative paths.
 * @param {{ allowBasenameFallback?: boolean }} [options] — if false, only exact landing-rel matches (used by media step).
 */
export async function rewriteLandingReferences(landingDir, mapping, options = {}) {
  const { allowBasenameFallback = true } = options;
  if (mapping.size === 0) return 0;
  const files = await collectFiles(landingDir, {
    extensions: ['.html', '.htm', '.css', '.js', '.mjs'],
    excludeDirs: [...IGNORE_DIRS],
  });

  // Pre-build index: basename -> Array<oldRelPosix> for slow-path lookup,
  // and exact old-rel -> new-rel for the common case.
  const byOldRel = new Map(mapping);
  const byBasename = new Map();
  for (const [oldRel] of mapping) {
    const base = path.posix.basename(oldRel);
    if (!byBasename.has(base)) byBasename.set(base, []);
    byBasename.get(base).push(oldRel);
  }

  let filesTouched = 0;

  for (const file of files) {
    const raw = await fs.readFile(file, 'utf8');
    const fileRelPosix = toPosix(path.relative(landingDir, file));
    const fileDirRelPosix = path.posix.dirname(fileRelPosix);
    let next = raw;
    let changed = false;

    // Match candidate reference literals in quotes or CSS url().
    // Captures paths with forward or backslashes, relative or absolute.
    const REF_RE = /(["'(=])\s*([^"'()\s>]*?\.[A-Za-z0-9]{1,8})(\s*)([)"'])/g;

    next = next.replace(REF_RE, (full, open, refRaw, tail, close) => {
      if (!refRaw) return full;
      const ref = refRaw.trim();
      // Skip protocols / anchors / data URIs.
      if (/^(?:https?:|data:|mailto:|tel:|javascript:|about:|blob:|#)/i.test(ref)) return full;
      if (ref.startsWith('//')) return full;

      // Strip query/hash for mapping, but preserve them in the output.
      const qIdx = Math.min(
        ref.includes('?') ? ref.indexOf('?') : Infinity,
        ref.includes('#') ? ref.indexOf('#') : Infinity,
      );
      const pathPart = Number.isFinite(qIdx) ? ref.slice(0, qIdx) : ref;
      const qhPart = Number.isFinite(qIdx) ? ref.slice(qIdx) : '';
      if (!pathPart) return full;

      // Resolve to landing-relative POSIX path.
      const withoutLeadingSlash = pathPart.replace(/^\//, '');
      const asFileDirBased = path.posix.normalize(
        fileDirRelPosix ? `${fileDirRelPosix}/${pathPart.replace(/\\/g, '/')}` : pathPart.replace(/\\/g, '/'),
      );

      const candidates = [
        pathPart.replace(/\\/g, '/'),
        withoutLeadingSlash,
        asFileDirBased,
      ].map(c => c.replace(/^\.\//, '')).map(c => path.posix.normalize(c));

      let newRel = null;
      for (const c of candidates) {
        if (byOldRel.has(c)) { newRel = byOldRel.get(c); break; }
      }
      if (!newRel && allowBasenameFallback) {
        // Bare filename only: `./index/4.png` must match exact oldRel, never another folder's `4.png`.
        const isBare = !pathPart.includes('/') && !pathPart.includes('\\');
        if (isBare) {
          const base = path.posix.basename(pathPart);
          const hits = byBasename.get(base);
          if (hits && hits.length === 1) {
            newRel = byOldRel.get(hits[0]);
          }
        }
      }
      if (!newRel) return full;

      // Build a new reference relative to the file's directory.
      const rewrittenRel = fileDirRelPosix
        ? path.posix.relative(fileDirRelPosix, newRel)
        : newRel;
      changed = true;
      return `${open}${rewrittenRel}${qhPart}${tail}${close}`;
    });

    if (changed) {
      await atomicWriteFile(file, next);
      filesTouched++;
    }
  }

  return filesTouched;
}

const ROOT_FAVICON_HREF = './favicon.ico';

function stripQueryHashHref(href) {
  const q = href.indexOf('?');
  const h = href.indexOf('#');
  let cut = Infinity;
  if (q !== -1) cut = Math.min(cut, q);
  if (h !== -1) cut = Math.min(cut, h);
  return Number.isFinite(cut) ? href.slice(0, cut) : href;
}

function isAppleTouchRel(rel) {
  return (rel || '').toLowerCase().includes('apple-touch');
}

function relMentionsIcon(rel) {
  const tokens = (rel || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  return tokens.includes('icon');
}

function isFaviconIcoHref(href) {
  if (!href) return false;
  const pathPart = stripQueryHashHref(href).replace(/\\/g, '/');
  return path.posix.basename(pathPart).toLowerCase() === 'favicon.ico';
}

function hrefIsRootRelativeFavicon(href) {
  if (!href) return false;
  const p = stripQueryHashHref(href).replace(/\\/g, '/');
  const norm = p.replace(/^\.\//, '');
  return norm === 'favicon.ico' || p === './favicon.ico';
}

/**
 * When the landing has root `index.html` / `index.htm`, move any nested
 * `favicon.ico` beside that HTML at `landingDir/favicon.ico`.
 *
 * Collision: if `favicon.ico` already exists at the landing root, keep the
 * root file, delete nested duplicates, and still register `oldRel → favicon.ico`
 * in `mapping` so `rewriteLandingReferences` fixes hrefs.
 *
 * @param {string} landingDir
 * @param {Map<string, string>} mapping landing-relative POSIX paths
 * @returns {Promise<number>} number of nested favicon files removed or relocated
 */
export async function hoistNestedFaviconToRoot(landingDir, mapping) {
  const hasRootIndex = await exists(path.join(landingDir, 'index.html'))
    || await exists(path.join(landingDir, 'index.htm'));
  if (!hasRootIndex) return 0;

  const files = await collectCandidateFiles(landingDir);
  const nested = [];
  for (const abs of files) {
    const rel = toPosix(path.relative(landingDir, abs));
    if (path.basename(rel).toLowerCase() !== 'favicon.ico') continue;
    const parts = rel.split('/');
    if (parts.length < 2) continue;
    nested.push(rel);
  }
  if (nested.length === 0) return 0;

  nested.sort((a, b) => a.localeCompare(b));
  const rootFav = path.join(landingDir, 'favicon.ico');
  const rootHasFavicon = await exists(rootFav);
  let n = 0;

  if (rootHasFavicon) {
    for (const rel of nested) {
      mapping.set(rel, 'favicon.ico');
      await fs.unlink(path.join(landingDir, rel));
      n++;
    }
    return n;
  }

  const [first, ...rest] = nested;
  await fs.rename(path.join(landingDir, first), rootFav);
  mapping.set(first, 'favicon.ico');
  n++;
  for (const rel of rest) {
    mapping.set(rel, 'favicon.ico');
    await fs.unlink(path.join(landingDir, rel));
    n++;
  }
  return n;
}

/**
 * When `favicon.ico` exists at the landing root, ensure root `index.html` /
 * `index.htm` declares `<link rel="icon" href="./favicon.ico">` (fix broken
 * nested hrefs after rewrite or insert if missing).
 *
 * @returns {Promise<number>} count of root HTML files updated
 */
export async function ensureRootFaviconLink(landingDir) {
  const rootIco = path.join(landingDir, 'favicon.ico');
  if (!(await exists(rootIco))) return 0;

  let touched = 0;
  for (const name of ['index.html', 'index.htm']) {
    const file = path.join(landingDir, name);
    if (!(await exists(file))) continue;

    const raw = await fs.readFile(file, 'utf8');
    const $ = loadHtml(raw);
    const head = $('head');
    if (!head.length) continue;

    let changed = false;
    let hasCorrect = false;

    head.find('link').each((_, el) => {
      const $el = $(el);
      const rel = $el.attr('rel') || '';
      if (isAppleTouchRel(rel)) return;
      if (!relMentionsIcon(rel)) return;
      const href = $el.attr('href');
      if (!isFaviconIcoHref(href)) return;
      if (hrefIsRootRelativeFavicon(href)) {
        if (href !== ROOT_FAVICON_HREF) {
          $el.attr('href', ROOT_FAVICON_HREF);
          changed = true;
        }
        hasCorrect = true;
        return;
      }
      $el.attr('href', ROOT_FAVICON_HREF);
      changed = true;
      hasCorrect = true;
    });

    if (!hasCorrect) {
      head.prepend(`<link rel="icon" href="${ROOT_FAVICON_HREF}">\n`);
      changed = true;
    }

    if (changed) {
      await atomicWriteFile(file, renderHtml($));
      touched++;
    }
  }

  return touched;
}

export class NormalizeStep extends Step {
  get name() { return 'normalize'; }
  get order() { return 35; }

  async run(ctx) {
    const { landingDir } = ctx.paths;
    const { logger, flags } = ctx;
    if (!landingDir) throw new Error('NormalizeStep: landingDir is not set');

    if (flags.dryRun) {
      logger.info(`[dry-run] skipping normalize`);
      ctx.stats.normalize = { moved: [], filesTouched: 0, dryRun: true };
      return;
    }

    for (const folder of TARGET_FOLDERS) {
      await ensureDir(path.join(landingDir, folder));
    }

    const files = await collectCandidateFiles(landingDir);

    // Files already inside target folders (at first level) keep their POSIX
    // prefix; they participate in collision detection but aren't moved.
    const usedNames = new Set();
    for (const f of files) {
      const rel = toPosix(path.relative(landingDir, f));
      const parts = rel.split('/');
      if (parts.length >= 2 && TARGET_FOLDERS.includes(parts[0])) {
        usedNames.add(`${parts[0]}/${parts.slice(1).join('/')}`);
      }
    }

    const mapping = new Map();
    const moved = [];

    for (const abs of files) {
      const rel = toPosix(path.relative(landingDir, abs));
      const parts = rel.split('/');
      // Already placed in a target folder at depth 1+: keep.
      if (parts.length >= 2 && TARGET_FOLDERS.includes(parts[0])) continue;
      // Root-level html / safelisted files: keep at root.
      if (parts.length === 1 && KEEP_AT_ROOT.has(parts[0].toLowerCase())) continue;

      const info = classifyFile(abs);
      if (info.kind === 'root-html') continue; // leave any .html/.htm at root
      if (!info.folder) continue; // unknown → leave alone

      const newRel = planTargetPath(abs, landingDir, info.folder, usedNames);
      if (newRel === rel) continue;
      const newAbs = path.join(landingDir, newRel);

      await ensureDir(path.dirname(newAbs));
      await fs.rename(abs, newAbs);
      mapping.set(rel, newRel);
      moved.push({ from: rel, to: newRel });
    }

    const faviconHoisted = await hoistNestedFaviconToRoot(landingDir, mapping);
    const filesTouched = await rewriteLandingReferences(landingDir, mapping);
    const faviconLinksUpdated = await ensureRootFaviconLink(landingDir);

    // Clean up now-empty, orphaned source folders (e.g. `Infobae1_files/`).
    await removeEmptyDirs(landingDir);

    ctx.stats.normalize = {
      moved,
      filesTouched,
      faviconHoisted,
      faviconLinksUpdated,
    };
    logger.info(
      `Normalize: moved ${moved.length} file(s), rewrote ${filesTouched} file(s)`
        + (faviconHoisted ? `, favicon hoist ${faviconHoisted}` : '')
        + (faviconLinksUpdated ? `, favicon link ${faviconLinksUpdated} html` : ''),
    );
  }
}

async function removeEmptyDirs(root) {
  async function walk(dir) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) {
        const full = path.join(dir, e.name);
        await walk(full);
      }
    }
    if (dir === root) return;
    try {
      const remaining = await fs.readdir(dir);
      if (remaining.length === 0) {
        await fs.rmdir(dir);
      }
    } catch { /* ignore */ }
  }
  await walk(root);
}

export const __test__ = {
  classifyFile,
  planTargetPath,
  rewriteLandingReferences,
  TARGET_FOLDERS,
  hoistNestedFaviconToRoot,
  ensureRootFaviconLink,
};
