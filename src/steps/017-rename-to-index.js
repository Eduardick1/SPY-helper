import fs from 'node:fs/promises';
import path from 'node:path';
import { Step } from '../pipeline/Step.js';
import {
  atomicWriteFile,
  collectFiles,
  exists,
} from '../utils/fs-ext.js';

const IGNORE_DIRS = ['node_modules', '.git'];
const PREFERRED_FALLBACK_NAMES = ['index.htm', 'main.html', 'main.htm'];

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * List HTML/HTM files that sit directly at `landingDir` root (depth 1).
 */
async function listRootHtml(landingDir) {
  const entries = await fs.readdir(landingDir, { withFileTypes: true });
  const out = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    const ext = path.extname(e.name).toLowerCase();
    if (ext !== '.html' && ext !== '.htm') continue;
    out.push(path.join(landingDir, e.name));
  }
  return out;
}

/**
 * Pick the "main" HTML file from a list of root-level candidates.
 * Priority: explicit preferred basenames → largest by size.
 */
async function pickMainHtml(candidates) {
  const byBase = new Map(candidates.map(f => [path.basename(f).toLowerCase(), f]));
  for (const want of PREFERRED_FALLBACK_NAMES) {
    if (byBase.has(want)) return byBase.get(want);
  }
  let best = null;
  let bestSize = -1;
  for (const f of candidates) {
    let size = 0;
    try { size = (await fs.stat(f)).size; } catch { /* ignore */ }
    if (size > bestSize) {
      best = f;
      bestSize = size;
    }
  }
  return best;
}

/**
 * Rewrite every text-file reference from `oldName` → `index.html`.
 * Uses basename token matching (same spirit as 035-normalize.js).
 */
async function rewriteReferencesToIndex(landingDir, oldName) {
  const files = await collectFiles(landingDir, {
    extensions: ['.html', '.htm', '.css', '.js', '.mjs'],
    excludeDirs: IGNORE_DIRS,
  });
  const reExact = new RegExp(
    `(^|[^A-Za-z0-9_\\-.])${escapeRegExp(oldName)}(?![A-Za-z0-9_\\-.])`,
    'g',
  );
  let touched = 0;
  for (const file of files) {
    let raw;
    try {
      raw = await fs.readFile(file, 'utf8');
    } catch { continue; }
    if (!raw.includes(oldName)) continue;
    const next = raw.replace(reExact, (m, pfx) => `${pfx}index.html`);
    if (next !== raw) {
      await atomicWriteFile(file, next);
      touched++;
    }
  }
  return touched;
}

export class RenameToIndexStep extends Step {
  get name() { return 'rename-to-index'; }
  get order() { return 17; }

  async run(ctx) {
    const { landingDir } = ctx.paths;
    const { logger, flags } = ctx;
    if (!landingDir) throw new Error('RenameToIndexStep: landingDir is not set');

    if (flags.dryRun) {
      logger.info(`[dry-run] skipping rename-to-index`);
      ctx.stats.renameToIndex = { from: null, to: null, filesTouched: 0, dryRun: true };
      return;
    }

    const rootHtml = await listRootHtml(landingDir);
    const indexAbs = path.join(landingDir, 'index.html');

    if (await exists(indexAbs)) {
      ctx.stats.renameToIndex = {
        from: null,
        to: 'index.html',
        filesTouched: 0,
        note: 'index.html already present',
      };
      logger.info('rename-to-index: index.html already exists — skipping');
      return;
    }

    if (rootHtml.length === 0) {
      ctx.addWarning('renameToIndex', 'no HTML at landing root');
      ctx.stats.renameToIndex = { from: null, to: null, filesTouched: 0, note: 'no HTML found' };
      return;
    }

    const main = rootHtml.length === 1 ? rootHtml[0] : await pickMainHtml(rootHtml);
    if (!main) {
      ctx.addWarning('renameToIndex', 'could not determine main HTML at landing root');
      ctx.stats.renameToIndex = { from: null, to: null, filesTouched: 0 };
      return;
    }
    const oldName = path.basename(main);
    await fs.rename(main, indexAbs);
    const filesTouched = await rewriteReferencesToIndex(landingDir, oldName);

    ctx.stats.renameToIndex = {
      from: toPosix(oldName),
      to: 'index.html',
      candidates: rootHtml.map(f => toPosix(path.basename(f))),
      filesTouched,
    };
    logger.info(
      `rename-to-index: ${oldName} → index.html ` +
      `(references rewritten in ${filesTouched} file(s))`,
    );
  }
}

export const __test__ = {
  pickMainHtml,
  rewriteReferencesToIndex,
  PREFERRED_FALLBACK_NAMES,
};
