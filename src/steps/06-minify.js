import fs from 'node:fs/promises';
import path from 'node:path';
import { minify as minifyJs } from 'terser';
import { minify as minifyHtml } from 'html-minifier-terser';
import { Step } from '../pipeline/Step.js';
import {
  collectFiles,
  atomicWriteFile,
  relPath,
} from '../utils/fs-ext.js';
import { summarizeMinifyError } from '../utils/minify-error.js';
import {
  stripCssComments,
  stripJsBlockCommentsConservative,
} from '../utils/strip-code-comments.js';

const HTML_OPTS = {
  collapseWhitespace: false,
  conservativeCollapse: false,
  removeComments: true,
  minifyCSS: false,
  minifyJS: false,
  removeAttributeQuotes: false,
  removeRedundantAttributes: true,
  useShortDoctype: true,
  collapseBooleanAttributes: true,
  preserveLineBreaks: true,
};

const JS_OPTS = {
  compress: {
    drop_console: false,
  },
  mangle: false,
  format: {
    comments: false,
  },
};

function isAlreadyMinified(file) {
  const name = path.basename(file).toLowerCase();
  return name.endsWith('.min.js') || name.endsWith('.min.css');
}

export class MinifyStep extends Step {
  get name() { return 'minify'; }
  get order() { return 60; }

  async run(ctx) {
    const { landingDir } = ctx.paths;
    const { logger, flags } = ctx;
    if (!landingDir) throw new Error('MinifyStep: landingDir is not set');

    const stats = {
      html: { files: 0, before: 0, after: 0, failed: [] },
      css: { files: 0, before: 0, after: 0, failed: [] },
      js: {
        files: 0,
        before: 0,
        after: 0,
        failed: [],
        aggressiveMinify: !!flags.minifyJs,
      },
      skipped: [],
    };

    const doMinifyJs = !!flags.minifyJs;
    if (!doMinifyJs) {
      logger.info(
        'JS: comment cleanup only (block /* */ stripped; use --minify-js for full terser minify)',
      );
    } else {
      logger.info('JS: aggressive minify enabled (--minify-js / LANDING_PROCESSOR_MINIFY_JS)');
    }

    const excludeDirs = ['node_modules', '.git'];
    const html = await collectFiles(landingDir, { extensions: ['.html', '.htm'], excludeDirs });
    const css = await collectFiles(landingDir, { extensions: ['.css'], excludeDirs });
    const js = await collectFiles(landingDir, { extensions: ['.js', '.mjs'], excludeDirs });

    for (const file of html) {
      const raw = await fs.readFile(file, 'utf8');
      stats.html.before += Buffer.byteLength(raw, 'utf8');
      try {
        const out = await minifyHtml(raw, HTML_OPTS);
        stats.html.after += Buffer.byteLength(out, 'utf8');
        stats.html.files++;
        if (!flags.dryRun) await atomicWriteFile(file, out);
      } catch (err) {
        stats.html.after += Buffer.byteLength(raw, 'utf8');
        const summary = summarizeMinifyError(err, { kind: 'html' });
        stats.html.failed.push({ file: relPath(landingDir, file), error: summary });
        ctx.addWarning('minify', `HTML minify failed for ${relPath(landingDir, file)}: ${summary}`);
      }
    }

    for (const file of css) {
      const raw = await fs.readFile(file, 'utf8');
      stats.css.before += Buffer.byteLength(raw, 'utf8');
      if (isAlreadyMinified(file)) {
        stats.css.after += Buffer.byteLength(raw, 'utf8');
        stats.skipped.push(relPath(landingDir, file));
        continue;
      }
      try {
        const out = stripCssComments(raw);
        stats.css.after += Buffer.byteLength(out, 'utf8');
        stats.css.files++;
        if (!flags.dryRun) await atomicWriteFile(file, out);
      } catch (err) {
        stats.css.after += Buffer.byteLength(raw, 'utf8');
        const summary = summarizeMinifyError(err, { kind: 'css' });
        stats.css.failed.push({ file: relPath(landingDir, file), error: summary });
        ctx.addWarning('minify', `CSS comment strip failed for ${relPath(landingDir, file)}: ${summary}`);
      }
    }

    for (const file of js) {
      const raw = await fs.readFile(file, 'utf8');
      stats.js.before += Buffer.byteLength(raw, 'utf8');
      if (isAlreadyMinified(file)) {
        stats.js.after += Buffer.byteLength(raw, 'utf8');
        stats.skipped.push(relPath(landingDir, file));
        continue;
      }
      try {
        let out;
        if (doMinifyJs) {
          const result = await minifyJs(raw, JS_OPTS);
          out = result.code ?? raw;
        } else {
          out = stripJsBlockCommentsConservative(raw);
        }
        stats.js.after += Buffer.byteLength(out, 'utf8');
        stats.js.files++;
        if (!flags.dryRun) await atomicWriteFile(file, out);
      } catch (err) {
        stats.js.after += Buffer.byteLength(raw, 'utf8');
        const summary = summarizeMinifyError(err, { kind: 'js' });
        stats.js.failed.push({ file: relPath(landingDir, file), error: summary });
        ctx.addWarning('minify', `JS processing failed for ${relPath(landingDir, file)}: ${summary}`);
      }
    }

    ctx.stats.minify = stats;
    const totalBefore = stats.html.before + stats.css.before + stats.js.before;
    const totalAfter = stats.html.after + stats.css.after + stats.js.after;
    const saved = totalBefore ? Math.round(((totalBefore - totalAfter) / totalBefore) * 100) : 0;
    logger.info(
      `Minified: html=${stats.html.files}, css=${stats.css.files}, js=${stats.js.files} ` +
      `(total ${saved}% smaller)`,
    );
  }
}
