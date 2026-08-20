import fs from 'node:fs/promises';
import { Step } from '../pipeline/Step.js';
import { atomicWriteFile, collectFiles } from '../utils/fs-ext.js';
import { loadHtml, renderHtml } from '../utils/html-parser.js';

const IGNORE_DIRS = ['node_modules', '.git', '__MACOSX'];

export class HtmlImageAttrsStep extends Step {
  get name() { return 'html-image-attrs'; }
  get order() { return 49; }

  async run(ctx) {
    const { landingDir } = ctx.paths;
    const { logger, flags, config } = ctx;
    if (!landingDir) throw new Error('HtmlImageAttrsStep: landingDir is not set');

    if (flags.dryRun) {
      logger.info('[dry-run] skipping html-image-attrs');
      ctx.stats.htmlImageAttrs = {
        filesTouched: 0,
        lazyAdded: 0,
        eagerPromoted: 0,
        decodingAdded: 0,
        dryRun: true,
      };
      return;
    }

    const hi = config?.htmlImageAttrs || {};
    const eagerCount = Math.max(0, Math.min(50, Number(hi.eagerImageCount ?? 1) || 1));
    const addDecoding = hi.addDecodingAsync !== false;
    const fetchPriorityHigh = hi.fetchPriorityHighForEager !== false;
    const eagerIdSet = new Set(
      (Array.isArray(hi.eagerImageIds) ? hi.eagerImageIds : [])
        .map((id) => String(id).trim())
        .filter(Boolean),
    );

    const htmlFiles = await collectFiles(landingDir, {
      extensions: ['.html', '.htm'],
      excludeDirs: IGNORE_DIRS,
    });

    let filesTouched = 0;
    let lazyAdded = 0;
    let eagerPromoted = 0;
    let decodingAdded = 0;

    for (const file of htmlFiles) {
      const raw = await fs.readFile(file, 'utf8');
      const $ = loadHtml(raw);
      const images = $('img');
      if (!images.length) continue;

      let changed = false;
      const domList = images.toArray();
      const priority = [];
      const rest = [];
      for (const el of domList) {
        const id = String($(el).attr('id') || '').trim();
        if (id && eagerIdSet.has(id)) priority.push(el);
        else rest.push(el);
      }
      const list = [...priority, ...rest];
      let eagerRemaining = eagerCount;

      for (const el of list) {
        const img = $(el);
        const src = (img.attr('src') || '').trim();
        if (!src) continue;

        const isEagerSlot = eagerRemaining > 0;
        if (isEagerSlot) eagerRemaining -= 1;

        if (isEagerSlot) {
          // LCP / above-the-fold heuristic: first N images stay eager, not lazy.
          img.attr('loading', 'eager');
          if (fetchPriorityHigh && !img.attr('fetchpriority')) {
            img.attr('fetchpriority', 'high');
          }
          if (addDecoding && !img.attr('decoding')) {
            img.attr('decoding', 'async');
            decodingAdded++;
          }

          eagerPromoted++;
          changed = true;
        } else {
          if (!img.attr('loading')) {
            img.attr('loading', 'lazy');
            lazyAdded++;
            changed = true;
          }
          if (addDecoding && !img.attr('decoding')) {
            img.attr('decoding', 'async');
            decodingAdded++;
            changed = true;
          }
        }
      }

      if (changed) {
        await atomicWriteFile(file, renderHtml($));
        filesTouched++;
      }
    }

    ctx.stats.htmlImageAttrs = {
      filesTouched,
      eagerImageCount: eagerCount,
      eagerPromoted,
      lazyAdded,
      decodingAdded,
    };
    logger.info(
      `html-image-attrs: eager=${eagerPromoted} (slots=${eagerCount}), lazy=${lazyAdded}, ` +
      `decoding+=${decodingAdded}, files=${filesTouched}`,
    );
  }
}
