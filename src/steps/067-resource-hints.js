import fs from 'node:fs/promises';
import path from 'node:path';
import { Step } from '../pipeline/Step.js';
import { atomicWriteFile, collectFiles, isFile } from '../utils/fs-ext.js';
import { loadHtml, renderHtml } from '../utils/html-parser.js';
import { formatPreloadHref } from '../utils/image-href.js';

const MARKER_PRECONNECT = 'preconnect-extra';
const MARKER_PRELOAD = 'lcp-preload';
const IGNORE_DIRS = ['node_modules', '.git', '__MACOSX'];

function isRemoteOrData(src) {
  return /^(?:https?:|data:|mailto:|tel:|javascript:|about:|blob:)/i.test(src) || src.startsWith('//');
}

function stripQueryHash(src) {
  const q = src.indexOf('?');
  const h = src.indexOf('#');
  let cut = Infinity;
  if (q !== -1) cut = Math.min(cut, q);
  if (h !== -1) cut = Math.min(cut, h);
  return Number.isFinite(cut) ? src.slice(0, cut) : src;
}

function resolveImgPath({ src, landingDir, fileDir }) {
  const cleaned = stripQueryHash(src).replace(/\\/g, '/');
  if (cleaned.startsWith('/')) {
    return path.resolve(landingDir, cleaned.replace(/^\/+/, ''));
  }
  return path.resolve(fileDir, cleaned);
}

/** Root-relative URL path for static server (leading slash, forward slashes). */
export function toRootHref(landingDir, absFilePath) {
  const rel = path.relative(landingDir, absFilePath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const posix = rel.split(path.sep).join('/');
  return `/${posix}`;
}

function parsePxAttr(val) {
  if (val == null || val === '') return null;
  const n = parseInt(String(val).trim(), 10);
  return Number.isFinite(n) ? n : null;
}

/** True when image is likely invisible / tracking-only (not LCP). */
export function imgExcludedFromLcp(img) {
  const w = parsePxAttr(img.attr('width'));
  const h = parsePxAttr(img.attr('height'));
  if (w !== null && h !== null && w <= 1 && h <= 1) return true;
  const style = (img.attr('style') || '').toLowerCase();
  if (/display\s*:\s*none/.test(style)) return true;
  if (/visibility\s*:\s*hidden/.test(style)) return true;
  if (/opacity\s*:\s*0\b/.test(style)) return true;
  return false;
}

function basenameBaseLower(src) {
  const clean = stripQueryHash(src).replace(/\\/g, '/');
  return path.posix.basename(clean).toLowerCase();
}

function shouldSkipLcpByBasename(src) {
  const base = basenameBaseLower(src);
  const stem = base.replace(/\.[^.]+$/, '');
  if (base.endsWith('.ico')) return true;
  if (/^(favicon|apple-touch-icon|mstile|android-chrome)/.test(stem)) return true;
  const deny = ['delivered', 'pixel', 'tracking'];
  for (const d of deny) {
    if (stem === d || stem.includes(d)) return true;
  }
  return false;
}

/**
 * Normalize user-provided origins for <link rel="preconnect"> (full URL with origin only).
 */
export function normalizePreconnectOrigins(origins) {
  const out = [];
  const seen = new Set();
  if (!Array.isArray(origins)) return out;
  for (const raw of origins) {
    if (typeof raw !== 'string') continue;
    const s = raw.trim();
    if (!s) continue;
    try {
      const u = new URL(s);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
      const origin = u.origin;
      const key = origin.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(origin);
    } catch {
      /* skip invalid */
    }
  }
  return out;
}

/**
 * Pick one local <img> for LCP preload heuristics.
 * Preference: fetchpriority=high, then id in eagerImageIds, else first local img in DOM order.
 * All `img` nodes are considered (plain `<img>` after picture-to-img unwrap).
 */
export function pickLcpLocalImg($, { landingDir, fileDir, eagerIdSet }) {
  const imgs = $('img').toArray();
  const locals = [];
  for (const el of imgs) {
    const img = $(el);
    const src = (img.attr('src') || '').trim();
    if (!src || isRemoteOrData(src)) continue;
    if (imgExcludedFromLcp(img)) continue;
    if (shouldSkipLcpByBasename(src)) continue;
    const abs = resolveImgPath({ src, landingDir, fileDir });
    locals.push({ el, img, abs, src });
  }

  function tierPick(predicate) {
    for (const row of locals) {
      if (!predicate(row)) continue;
      return row;
    }
    return null;
  }

  const high = tierPick((row) => {
    const fp = (row.img.attr('fetchpriority') || '').toLowerCase();
    return fp === 'high';
  });
  if (high) return high;

  if (eagerIdSet && eagerIdSet.size) {
    const byId = tierPick((row) => {
      const id = String(row.img.attr('id') || '').trim();
      return id && eagerIdSet.has(id);
    });
    if (byId) return byId;
  }

  return locals[0] || null;
}

function stripOurHints($) {
  $(`link[data-spyowl-our="${MARKER_PRECONNECT}"]`).remove();
  $(`link[data-spyowl-our="${MARKER_PRELOAD}"]`).remove();
}

function ensureHead($) {
  let head = $('head');
  if (head.length === 0) {
    const html = $('html');
    if (html.length === 0) {
      $.root().prepend('<html><head></head><body></body></html>');
      head = $('head');
    } else {
      html.prepend('<head></head>');
      head = $('head');
    }
  }
  return head;
}

export class ResourceHintsStep extends Step {
  get name() { return 'resource-hints'; }
  /** After minify (60), before prune (65). */
  get order() { return 62; }

  async run(ctx) {
    const { landingDir } = ctx.paths;
    const { logger, flags, config } = ctx;
    if (!landingDir) throw new Error('ResourceHintsStep: landingDir is not set');

    const rh = config?.resourceHints || {};
    const preconnectOrigins = normalizePreconnectOrigins(rh.preconnectOrigins);
    const lcp = rh.lcpPreload || {};
    const lcpEnabled = lcp.enabled !== false;

    const hi = config?.htmlImageAttrs || {};
    const eagerIdSet = new Set(
      (Array.isArray(hi.eagerImageIds) ? hi.eagerImageIds : [])
        .map((id) => String(id).trim())
        .filter(Boolean),
    );

    if (flags.dryRun) {
      logger.info('[dry-run] skipping resource-hints');
      ctx.stats.resourceHints = {
        dryRun: true,
        preconnectOrigins: preconnectOrigins.length,
        lcpPreload: lcpEnabled,
      };
      return;
    }

    const htmlFiles = await collectFiles(landingDir, {
      extensions: ['.html', '.htm'],
      excludeDirs: IGNORE_DIRS,
    });

    let filesTouched = 0;
    let preconnectLinksTotal = 0;
    let preloadLinksTotal = 0;

    for (const file of htmlFiles) {
      const raw = await fs.readFile(file, 'utf8');
      const $ = loadHtml(raw);
      stripOurHints($);
      const head = ensureHead($);

      const parts = [];
      for (const origin of preconnectOrigins) {
        parts.push(
          `<link rel="preconnect" href="${origin}" crossorigin data-spyowl-our="${MARKER_PRECONNECT}">`,
        );
        preconnectLinksTotal++;
      }

      if (lcpEnabled) {
        const fileDir = path.dirname(file);
        const pick = pickLcpLocalImg($, { landingDir, fileDir, eagerIdSet });
        if (pick) {
          const ok = await isFile(pick.abs);
          if (ok) {
            const href = formatPreloadHref(landingDir, file, pick.abs);
            if (href) {
              parts.push(
                `<link rel="preload" as="image" href="${href}" data-spyowl-our="${MARKER_PRELOAD}">`,
              );
              preloadLinksTotal++;
            }
          }
        }
      }

      if (parts.length) {
        head.prepend(parts.join(''));
      }

      const next = renderHtml($);
      if (next !== raw) {
        await atomicWriteFile(file, next);
        filesTouched++;
      }
    }

    ctx.stats.resourceHints = {
      filesTouched,
      preconnectLinks: preconnectLinksTotal,
      lcpPreloadLinks: preloadLinksTotal,
    };

    logger.info(
      `Resource hints: ${filesTouched} HTML file(s), ` +
      `${preconnectLinksTotal} preconnect(s), ${preloadLinksTotal} LCP preload(s)`,
    );
  }
}

export const __test__ = {
  normalizePreconnectOrigins,
  pickLcpLocalImg,
  toRootHref,
  resolveImgPath,
  stripQueryHash,
  isRemoteOrData,
  imgExcludedFromLcp,
};
