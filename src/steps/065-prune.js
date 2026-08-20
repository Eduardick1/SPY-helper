import fs from 'node:fs/promises';
import path from 'node:path';
import { Step } from '../pipeline/Step.js';
import { collectFiles, safeResolveWithinRoot } from '../utils/fs-ext.js';
import { loadHtml } from '../utils/html-parser.js';
import { localRefPathVariants } from '../utils/ref-path-variants.js';

const SAFE_BASENAMES = new Set([
  'index.html', 'index.htm',
  'robots.txt', 'sitemap.xml',
  'favicon.ico', 'manifest.webmanifest', 'site.webmanifest',
  'style.css', 'style.min.css',
  '.htaccess',
]);

const IGNORE_DIRS = ['node_modules', '.git'];

function toPosix(p) {
  return p.split(path.sep).join('/');
}

/**
 * Extract referenced local paths from arbitrary text.
 * Returns a set of candidate filenames/relative paths (POSIX).
 */
function extractRefsFromText(text) {
  const refs = new Set();
  if (!text) return refs;
  // quoted strings
  const QUOTE_RE = /(["'])([^"'\n<>]{1,500}(?:\.[A-Za-z0-9]{1,8}|%2[eE][A-Za-z0-9]{1,8})(?:\?[^"'#\s<>]*)?)\1/g;
  let m;
  while ((m = QUOTE_RE.exec(text)) !== null) {
    const val = m[2];
    if (!val) continue;
    refs.add(stripQuery(val));
  }
  // CSS url(...)
  const URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
  while ((m = URL_RE.exec(text)) !== null) {
    refs.add(stripQuery(m[2]));
  }
  // @import '…'
  const IMPORT_RE = /@import\s+(?:url\()?\s*['"]([^'"]+)['"]\s*\)?/gi;
  while ((m = IMPORT_RE.exec(text)) !== null) {
    refs.add(stripQuery(m[1]));
  }
  return refs;
}

function stripQuery(s) {
  return s.split('?')[0].split('#')[0].trim();
}

/**
 * Resolve `<link rel="…icon…">` hrefs so favicon files stay reachable when cited only there.
 */
async function mergeIconLinkRefs(landingDir, htmlAbsPaths, reachable, allRelSet) {
  for (const file of htmlAbsPaths) {
    let raw;
    try {
      raw = await fs.readFile(file, 'utf8');
    } catch {
      continue;
    }
    const $ = loadHtml(raw);
    const fileDir = path.dirname(file);
    $('link[rel][href]').each((_, el) => {
      const relAttr = ($(el).attr('rel') || '').toLowerCase();
      if (!/\b(icon|shortcut|apple-touch-icon|apple-touch-icon-precomposed|mask-icon)\b/i.test(relAttr)) return;
      const href = $(el).attr('href');
      if (!href) return;
      const resolved = resolveRef(landingDir, fileDir, stripQuery(href), allRelSet);
      if (resolved) reachable.add(resolved);
    });
  }
}

function isExternal(ref) {
  return /^(?:https?:)?\/\//i.test(ref) || ref.startsWith('data:') || ref.startsWith('mailto:') || ref.startsWith('tel:') || ref.startsWith('javascript:');
}

/**
 * Resolve `ref` (relative to fileDir) to a landingDir-relative POSIX path.
 * Returns null if it cannot be normalized inside landingDir.
 */
function resolveRef(landingDir, fileDir, ref, allRelSet = null) {
  if (!ref || isExternal(ref) || ref.startsWith('#')) return null;
  for (const candidate of localRefPathVariants(ref)) {
    const abs = safeResolveWithinRoot(landingDir, fileDir, candidate);
    if (!abs) continue;
    const rel = toPosix(path.relative(landingDir, abs));
    if (allRelSet && !allRelSet.has(rel)) continue;
    return rel;
  }
  return null;
}

export class PruneStep extends Step {
  get name() { return 'prune'; }
  get order() { return 65; }

  async run(ctx) {
    const { landingDir } = ctx.paths;
    const { logger, flags } = ctx;
    if (!landingDir) throw new Error('PruneStep: landingDir is not set');

    if (flags.dryRun) {
      logger.info(`[dry-run] skipping prune`);
      ctx.stats.prune = { removed: [], kept: 0, dryRun: true };
      return;
    }

    const allFiles = await collectFiles(landingDir, { excludeDirs: IGNORE_DIRS });
    const allRel = allFiles.map(f => toPosix(path.relative(landingDir, f)));
    const allRelSet = new Set(allRel);

    // Entry points: every *.html / *.htm at any depth.
    const entries = allFiles.filter(f => /\.(html?|htm)$/i.test(f));

    const reachable = new Set();
    const queue = entries.map(f => ({
      abs: f,
      rel: toPosix(path.relative(landingDir, f)),
    }));
    for (const e of queue) reachable.add(e.rel);

    // Transitively walk refs inside HTML/CSS/JS files.
    for (let i = 0; i < queue.length; i++) {
      const cur = queue[i];
      const ext = path.extname(cur.abs).toLowerCase();
      const isTextLike =
        ext === '.html' || ext === '.htm' || ext === '.css' ||
        ext === '.js' || ext === '.mjs' || ext === '.cjs' || ext === '.svg';
      if (!isTextLike) continue;
      let text;
      try { text = await fs.readFile(cur.abs, 'utf8'); } catch { continue; }
      const refs = extractRefsFromText(text);
      for (const r of refs) {
        const resolved = resolveRef(landingDir, path.dirname(cur.abs), r, allRelSet);
        if (!resolved) continue;
        if (reachable.has(resolved)) continue;
        if (!allRelSet.has(resolved)) continue;
        reachable.add(resolved);
        queue.push({
          abs: path.join(landingDir, resolved),
          rel: resolved,
        });
      }
    }

    await mergeIconLinkRefs(landingDir, entries.map(e => e.abs), reachable, allRelSet);

    // Always keep safe basenames at the root and already-reachable files.
    const safeReach = new Set(reachable);
    for (const rel of allRel) {
      const parts = rel.split('/');
      if (parts.length === 1 && SAFE_BASENAMES.has(parts[0].toLowerCase())) {
        safeReach.add(rel);
      }
    }

    // Candidates for deletion: anything inside the five canonical asset folders
    // that's not reachable.  We don't touch untracked stuff outside those
    // folders (leave the root alone to avoid surprises).
    const PRUNABLE_PREFIXES = ['css/', 'js/', 'images/', 'img/', 'fonts/', 'video/'];
    const removed = [];
    for (const rel of allRel) {
      if (safeReach.has(rel)) continue;
      const prunable = PRUNABLE_PREFIXES.some(p => rel.startsWith(p));
      if (!prunable) continue;
      // Keep the consolidated style file even if no HTML pointed at it yet.
      if (rel === 'css/style.css' || rel === 'css/style.min.css') continue;
      const abs = path.join(landingDir, rel);
      let size = 0;
      try { size = (await fs.stat(abs)).size; } catch { /* ignore */ }
      try {
        await fs.unlink(abs);
        removed.push({ file: rel, size });
      } catch (err) {
        ctx.addWarning('prune', `Could not remove ${rel}: ${err.message}`);
      }
    }

    ctx.stats.prune = { removed, kept: safeReach.size };
    logger.info(`Prune: removed ${removed.length} unused file(s), kept ${safeReach.size}`);
  }
}

export const __test__ = {
  resolveRef,
  extractRefsFromText,
};
