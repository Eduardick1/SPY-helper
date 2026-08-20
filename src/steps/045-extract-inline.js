import fs from 'node:fs/promises';
import path from 'node:path';
import { Step } from '../pipeline/Step.js';
import { loadHtml, renderHtml } from '../utils/html-parser.js';
import {
  atomicWriteFile,
  collectFiles,
  ensureDir,
} from '../utils/fs-ext.js';
import { shortHash } from '../utils/url-ext.js';
import { matchPattern } from '../config/loader.js';

const OUR_MARKER = 'data-spyowl-our';
const KEEP_INLINE_ATTR = 'data-spyowl-keep-inline';

function looksLikeDateHandlingScript(code) {
  if (!code) return false;
  if (/new\s+Date\s*\(/.test(code)) return true;
  if (/Date\.now\s*\(/.test(code)) return true;
  if (/\.getTime\s*\(/.test(code)) return true;
  if (/toLocaleDateString\s*\(/.test(code)) return true;
  return false;
}

/**
 * Tiny inline scripts that only call `getDate(...)` (e.g. `getDate(-3);`) should stay inline —
 * extracting them is noisy and may affect relative-date UI.
 */
export function looksLikeGetDateCallScript(code) {
  if (!code) return false;
  const t = code.trim();
  if (!/\bgetDate\s*\(/.test(t)) return false;
  const rest = t
    .replace(/\bgetDate\s*\([^)]*\)/g, '')
    .replace(/;/g, '')
    .replace(/\s+/g, '');
  return rest === '';
}

/**
 * Only large inline script bodies are extracted to external files.
 * charCount = trimmed length; lineCount = non-empty trimmed lines (split on \\r?\\n).
 */
export function shouldExtractInlineScriptBody(content) {
  const charCount = content.trim().length;
  const lineCount = content.split(/\r?\n/).filter((line) => line.trim().length > 0).length;
  return lineCount > 5 || charCount > 100;
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

/**
 * Extracts <style>...</style> blocks and <script>...</script> blocks (no src)
 * into standalone files under css/ and js/, replacing the inline nodes with
 * <link rel="stylesheet"> and <script src>.  Our-scripts are never touched.
 */
export class ExtractInlineStep extends Step {
  get name() { return 'extract-inline'; }
  get order() { return 45; }

  async run(ctx) {
    const { landingDir } = ctx.paths;
    const { logger, flags, config } = ctx;
    if (!landingDir) throw new Error('ExtractInlineStep: landingDir is not set');

    if (flags.dryRun) {
      logger.info(`[dry-run] skipping extract-inline`);
      ctx.stats.extractInline = { styles: 0, scripts: 0, filesTouched: 0, droppedHtmlDumps: 0, dryRun: true };
      return;
    }

    const cssDir = path.join(landingDir, 'css');
    const jsDir = path.join(landingDir, 'js');
    await ensureDir(cssDir);
    await ensureDir(jsDir);

    const htmlDumpPatterns = flags.stripHtmlConsoleDumps === false
      ? []
      : (config?.blacklist?.compiledHtmlDumpPatterns || []);

    const htmlFiles = await collectFiles(landingDir, { extensions: ['.html', '.htm'] });
    let styles = 0;
    let scripts = 0;
    let filesTouched = 0;
    let droppedHtmlDumps = 0;

    for (const file of htmlFiles) {
      const raw = await fs.readFile(file, 'utf8');
      const $ = loadHtml(raw);
      const fileDir = path.dirname(file);
      const fileBase = path.basename(file, path.extname(file));
      let changed = false;
      let localStyleIdx = 0;
      let localScriptIdx = 0;

      $('style').each((_, el) => {
        if ($(el).attr(OUR_MARKER) !== undefined) return;
        const content = $(el).html() || '';
        if (!content.trim()) { $(el).remove(); changed = true; return; }
        const hash = shortHash(content + ':' + fileBase + ':style:' + localStyleIdx);
        const outName = `inline-${fileBase}-${localStyleIdx}-${hash}.css`;
        localStyleIdx++;
        const outAbs = path.join(cssDir, outName);
        // sync write via fs; acceptable inside this synchronous cheerio walk
        // but we need to defer until after traversal, so just stash on the element
        $(el).attr('data-inline-out', outAbs);
        $(el).attr('data-inline-body', content);
        styles++;
      });

      $('script:not([src])').each((_, el) => {
        if ($(el).attr(OUR_MARKER) !== undefined) return;
        if ($(el).attr(KEEP_INLINE_ATTR) !== undefined) return;
        const type = ($(el).attr('type') || '').toLowerCase();
        // Skip known non-executable blocks (JSON-LD, templates).
        if (type && type !== 'application/javascript' && type !== 'text/javascript' && type !== 'module') return;
        const content = $(el).html() || '';
        if (!content.trim()) { $(el).remove(); changed = true; return; }
        if (looksLikeDateHandlingScript(content)) return;
        if (looksLikeGetDateCallScript(content)) return;
        // Drop inline scripts that print document HTML to the browser console.
        if (htmlDumpPatterns.length) {
          for (const p of htmlDumpPatterns) {
            if (matchPattern(content, p)) {
              $(el).remove();
              changed = true;
              droppedHtmlDumps++;
              return;
            }
          }
        }
        if (!shouldExtractInlineScriptBody(content)) return;
        const hash = shortHash(content + ':' + fileBase + ':script:' + localScriptIdx);
        const outName = `inline-${fileBase}-${localScriptIdx}-${hash}.js`;
        localScriptIdx++;
        const outAbs = path.join(jsDir, outName);
        $(el).attr('data-inline-out', outAbs);
        $(el).attr('data-inline-body', content);
        scripts++;
      });

      // Now write files and rewrite elements.
      const pending = [];
      $('style[data-inline-out]').each((_, el) => {
        const outAbs = $(el).attr('data-inline-out');
        const body = $(el).attr('data-inline-body') || '';
        const rel = toPosix(path.relative(fileDir, outAbs));
        pending.push({ outAbs, body, el, replacement: `<link rel="stylesheet" href="${rel}">` });
      });
      $('script[data-inline-out]').each((_, el) => {
        const outAbs = $(el).attr('data-inline-out');
        const body = $(el).attr('data-inline-body') || '';
        const rel = toPosix(path.relative(fileDir, outAbs));
        const attrs = [];
        const type = $(el).attr('type');
        if (type === 'module') attrs.push('type="module"');
        if ($(el).attr('async') !== undefined) attrs.push('async');
        if ($(el).attr('defer') !== undefined) attrs.push('defer');
        const extra = attrs.length ? ` ${attrs.join(' ')}` : '';
        pending.push({ outAbs, body, el, replacement: `<script src="${rel}"${extra}></script>` });
      });

      for (const p of pending) {
        await atomicWriteFile(p.outAbs, p.body);
        $(p.el).replaceWith(p.replacement);
        changed = true;
      }

      if (changed) {
        await atomicWriteFile(file, renderHtml($));
        filesTouched++;
      }
    }

    ctx.stats.extractInline = { styles, scripts, filesTouched, droppedHtmlDumps };
    logger.info(
      `Extracted inline: styles=${styles}, scripts=${scripts}, files=${filesTouched}` +
      (droppedHtmlDumps ? `, dropped html-dumps=${droppedHtmlDumps}` : ''),
    );
  }
}
