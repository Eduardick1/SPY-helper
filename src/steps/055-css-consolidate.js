import fs from 'node:fs/promises';
import path from 'node:path';
import { minify as minifyCss } from 'csso';
import { Step } from '../pipeline/Step.js';
import {
  stripCssComments,
  relaxCssBlockSeparators,
} from '../utils/strip-code-comments.js';
import { loadHtml, renderHtml } from '../utils/html-parser.js';
import {
  atomicWriteFile,
  collectFiles,
  ensureDir,
} from '../utils/fs-ext.js';
import { rewriteMq4WidthLtPxMedia } from '../utils/css-mq4-purge-compat.js';

const OUR_MARKER = 'data-spyowl-our';
const OUT_CSS_REL = 'css/style.css';

async function loadPurgeCss() {
  try {
    const mod = await import('purgecss');
    return mod.PurgeCSS || mod.default?.PurgeCSS || null;
  } catch {
    return null;
  }
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function parseRegexLiteral(text) {
  const m = text.match(/^\/(.+)\/([a-z]*)$/i);
  if (!m) return null;
  return { source: m[1], flags: m[2] };
}

function parseRegexCsvSafelist(csv, onInvalid = () => {}) {
  if (!csv) return [];
  return csv
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
    .flatMap((pattern) => {
      try {
        return [new RegExp(pattern)];
      } catch (err) {
        onInvalid(pattern, err);
        return [];
      }
    });
}

function parseConfigRegexSafelist(list, onInvalid = () => {}) {
  if (!Array.isArray(list)) return [];
  return list.flatMap((pattern) => {
    if (pattern instanceof RegExp) return [pattern];
    if (typeof pattern !== 'string' || !pattern.trim()) return [];
    try {
      return [new RegExp(pattern)];
    } catch (err) {
      onInvalid(pattern, err);
      return [];
    }
  });
}

function parseVariableSafelistEntries(list, onInvalid = () => {}) {
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry) => {
    if (entry instanceof RegExp) return [entry];
    if (typeof entry !== 'string') return [];
    const trimmed = entry.trim();
    if (!trimmed) return [];
    const regex = parseRegexLiteral(trimmed);
    if (!regex) return [trimmed];
    try {
      return [new RegExp(regex.source, regex.flags)];
    } catch (err) {
      onInvalid(trimmed, err);
      return [];
    }
  });
}

function parseVariableCsvSafelist(csv, onInvalid = () => {}) {
  if (!csv) return [];
  const list = csv.split(',').map(s => s.trim()).filter(Boolean);
  return parseVariableSafelistEntries(list, onInvalid);
}

function extractCssTokens(content) {
  // Tailwind-like extractor: keeps bracketed/arbitrary utility classes such as
  // `max-w-[1352px]` and variant chains without trailing pseudo separators.
  return content.match(/[^<>"'`\s]*[^<>"'`\s:]/g) || [];
}

/**
 * Determine the order of local stylesheets as they appear across all HTMLs.
 * Uses first-seen ordering.  Only .css files under landingDir are returned.
 */
async function collectLinkOrder(htmlFiles, landingDir) {
  const order = [];
  const seen = new Set();
  for (const file of htmlFiles) {
    const raw = await fs.readFile(file, 'utf8');
    const $ = loadHtml(raw);
    const fileDir = path.dirname(file);
    $('link[rel="stylesheet"][href]').each((_, el) => {
      if ($(el).attr(OUR_MARKER) !== undefined) return;
      const href = $(el).attr('href') || '';
      if (!href || /^(?:https?:)?\/\//i.test(href) || href.startsWith('data:')) return;
      const abs = path.resolve(fileDir, href.split('?')[0].split('#')[0]);
      if (!abs.startsWith(landingDir)) return;
      const rel = toPosix(path.relative(landingDir, abs));
      if (!seen.has(rel)) {
        seen.add(rel);
        order.push(rel);
      }
    });
  }
  return order;
}

export class CssConsolidateStep extends Step {
  get name() { return 'css-consolidate'; }
  get order() { return 55; }

  async run(ctx) {
    const { landingDir } = ctx.paths;
    const { logger, flags, config } = ctx;
    if (!landingDir) throw new Error('CssConsolidateStep: landingDir is not set');

    if (flags.dryRun) {
      logger.info(`[dry-run] skipping css-consolidate`);
      ctx.stats.cssConsolidate = { merged: [], unusedSelectors: 0, before: 0, after: 0, dryRun: true };
      return;
    }

    const cssDir = path.join(landingDir, 'css');
    await ensureDir(cssDir);

    const htmlFiles = await collectFiles(landingDir, { extensions: ['.html', '.htm'] });
    const allCss = await collectFiles(landingDir, { extensions: ['.css'] });
    if (allCss.length === 0) {
      ctx.stats.cssConsolidate = { merged: [], unusedSelectors: 0, before: 0, after: 0 };
      logger.info(`CSS: nothing to consolidate`);
      return;
    }

    const linkOrder = await collectLinkOrder(htmlFiles, landingDir);
    const allCssRel = allCss.map(p => toPosix(path.relative(landingDir, p)));
    const orphaned = allCssRel.filter(r => !linkOrder.includes(r)).sort();
    const ordered = [...linkOrder.filter(r => allCssRel.includes(r)), ...orphaned];

    let combined = '';
    let beforeBytes = 0;
    for (const rel of ordered) {
      const abs = path.join(landingDir, rel);
      let raw;
      try {
        raw = await fs.readFile(abs, 'utf8');
      } catch { continue; }
      beforeBytes += Buffer.byteLength(raw, 'utf8');
      combined += `\n/* === ${rel} === */\n${raw}\n`;
    }

    // csso and PurgeCSS both mishandle MQ4 `@media (width < Npx)` (blocks dropped or emptied).
    // Rewrite to classic max-width before minify/purge.
    const combinedMqCompat = rewriteMq4WidthLtPxMedia(combined);

    // Normalize with csso before PurgeCSS: PostCSS (inside PurgeCSS) is stricter than some
    // vendor CSS; minification often fixes "Missed semicolon" parse failures on merged input.
    let cssForPurge = combinedMqCompat;
    try {
      cssForPurge = minifyCss(combinedMqCompat, { restructure: false }).css;
    } catch (err) {
      ctx.addWarning('css-consolidate', `csso pre-purge normalize failed, using raw merge: ${err.message}`);
      cssForPurge = combinedMqCompat;
    }

    // PurgeCSS (optional — fall back to raw merge if purgecss isn't installed).
    const PurgeCSS = await loadPurgeCss();
    let purged = cssForPurge;
    let unusedSelectors = 0;
    if (PurgeCSS && !flags.skipCssPurge) {
      try {
        const warnInvalidSelector = (pattern, err) => {
          ctx.addWarning('css-consolidate', `invalid selector safelist regex "${pattern}": ${err.message}`);
        };
        const warnInvalidVariable = (pattern, err) => {
          ctx.addWarning('css-consolidate', `invalid variable safelist pattern "${pattern}": ${err.message}`);
        };
        const selectorSafelist = [
          /^data-spyowl-/,
          /^spyowl-/,
          /^pattern-/,
          /\bpattern-bg\b/,
          ...parseRegexCsvSafelist(flags.cssSafelist, warnInvalidSelector),
          ...parseConfigRegexSafelist(config?.cssSafelist, warnInvalidSelector),
          ...parseConfigRegexSafelist(config?.cssPurge?.cssSafelist, warnInvalidSelector),
        ];
        const variableSafelist = [
          /^--tw-/,
          '--primary',
          '--secondary',
          ...parseVariableCsvSafelist(flags.cssVarsSafelist, warnInvalidVariable),
          ...parseConfigRegexSafelist(config?.cssVariablesSafelist, warnInvalidVariable),
          ...parseConfigRegexSafelist(config?.cssPurge?.cssVariablesSafelist, warnInvalidVariable),
        ];
        const purger = new PurgeCSS();
        const result = await purger.purge({
          content: [
            { raw: await concatFiles(htmlFiles), extension: 'html' },
            { raw: await concatFiles(await collectFiles(landingDir, { extensions: ['.js', '.mjs'] })), extension: 'js' },
          ],
          css: [{ raw: cssForPurge }],
          variables: true,
          safelist: {
            standard: selectorSafelist,
            variables: variableSafelist,
          },
          defaultExtractor: extractCssTokens,
        });
        if (result?.[0]?.css) {
          const before = cssForPurge.length;
          purged = result[0].css;
          unusedSelectors = Math.max(0, before - purged.length);
        }
      } catch (err) {
        ctx.addWarning('css-consolidate', `PurgeCSS failed, using pre-purge merge: ${err.message}`);
        purged = cssForPurge;
      }
    } else if (!PurgeCSS) {
      ctx.addWarning('css-consolidate', 'purgecss not installed — unused styles NOT removed');
    }

    let finalCss;
    try {
      finalCss = relaxCssBlockSeparators(stripCssComments(purged));
    } catch (err) {
      ctx.addWarning('css-consolidate', `CSS finalize (comment strip / line breaks) failed: ${err.message}`);
      finalCss = relaxCssBlockSeparators(purged);
    }

    const outAbs = path.join(landingDir, OUT_CSS_REL);
    await atomicWriteFile(outAbs, finalCss);
    const afterBytes = Buffer.byteLength(finalCss, 'utf8');

    // Remove old CSS files (not our-marked, not the newly written one).
    const outAbsReal = path.resolve(outAbs);
    const removed = [];
    for (const rel of ordered) {
      const abs = path.resolve(path.join(landingDir, rel));
      if (abs === outAbsReal) continue;
      try {
        await fs.unlink(abs);
        removed.push(rel);
      } catch { /* ignore */ }
    }

    // Replace every local <link rel="stylesheet"> with a single one pointing
    // to css/style.css (readable layout; minify step strips HTML comments / CSS block comments). Preserves any our-marked links.
    for (const file of htmlFiles) {
      const raw = await fs.readFile(file, 'utf8');
      const $ = loadHtml(raw);
      const fileDir = path.dirname(file);
      const linkRel = toPosix(path.relative(fileDir, outAbs));
      let changed = false;
      let replaced = false;

      $('link[rel="stylesheet"][href]').each((_, el) => {
        if ($(el).attr(OUR_MARKER) !== undefined) return;
        const href = $(el).attr('href') || '';
        if (/^(?:https?:)?\/\//i.test(href) || href.startsWith('data:')) return;
        if (!replaced) {
          $(el).attr('href', linkRel);
          replaced = true;
        } else {
          $(el).remove();
        }
        changed = true;
      });

      if (!replaced) {
        // No existing local stylesheet link in this page — inject one in <head>.
        const head = $('head');
        if (head.length) {
          head.append(`\n  <link rel="stylesheet" href="${linkRel}">\n`);
          changed = true;
        }
      }

      if (changed) await atomicWriteFile(file, renderHtml($));
    }

    ctx.stats.cssConsolidate = {
      merged: ordered,
      outRel: OUT_CSS_REL,
      removedSourceFiles: removed,
      before: beforeBytes,
      after: afterBytes,
      unusedSelectorsBytes: unusedSelectors,
    };
    logger.info(
      `CSS: merged ${ordered.length} file(s) → ${OUT_CSS_REL} ` +
      `(${beforeBytes} → ${afterBytes} bytes)`,
    );
  }
}

async function concatFiles(files) {
  let out = '';
  for (const f of files) {
    try { out += await fs.readFile(f, 'utf8'); out += '\n'; } catch { /* ignore */ }
  }
  return out;
}
