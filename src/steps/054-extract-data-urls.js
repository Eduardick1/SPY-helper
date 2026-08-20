import fs from 'node:fs/promises';
import path from 'node:path';
import { Step } from '../pipeline/Step.js';
import {
  atomicWriteFile,
  collectFiles,
  ensureDir,
} from '../utils/fs-ext.js';
import { shortHash } from '../utils/url-ext.js';

const IGNORE_DIRS = ['node_modules', '.git', '__MACOSX'];

// Match `url(data:mime[;charset=...][;base64],DATA)`.
// DATA may contain whitespace / `\ ` continuation / percent-escapes;
// we clean it up after capture.
const DATA_URL_RE = /url\(\s*(['"]?)data:([^;,)]+?)((?:;[^,)]+)*),([^)"']*?)\1\s*\)/gi;

const MIME_MAP = {
  'application/font-woff': { folder: 'fonts', ext: '.woff' },
  'font/woff':             { folder: 'fonts', ext: '.woff' },
  'font/woff2':            { folder: 'fonts', ext: '.woff2' },
  'application/font-woff2':{ folder: 'fonts', ext: '.woff2' },
  'font/ttf':              { folder: 'fonts', ext: '.ttf' },
  'application/x-font-ttf':{ folder: 'fonts', ext: '.ttf' },
  'font/otf':              { folder: 'fonts', ext: '.otf' },
  'application/vnd.ms-fontobject': { folder: 'fonts', ext: '.eot' },
  'image/png':   { folder: 'img', ext: '.png' },
  'image/jpeg':  { folder: 'img', ext: '.jpg' },
  'image/jpg':   { folder: 'img', ext: '.jpg' },
  'image/gif':   { folder: 'img', ext: '.gif' },
  'image/webp':  { folder: 'img', ext: '.webp' },
  'image/svg+xml': { folder: 'img', ext: '.svg' },
};

function cleanBase64(str) {
  // Remove whitespace, backslash-space escapes, backslash-newline continuations.
  return String(str || '')
    .replace(/\\\s/g, '')
    .replace(/\\[\r\n]+/g, '')
    .replace(/[\r\n]+/g, '')
    .replace(/\s+/g, '')
    .trim();
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

export class ExtractDataUrlsStep extends Step {
  get name() { return 'extract-data-urls'; }
  get order() { return 54; }

  async run(ctx) {
    const { landingDir } = ctx.paths;
    const { logger, flags } = ctx;
    if (!landingDir) throw new Error('ExtractDataUrlsStep: landingDir is not set');

    if (flags.dryRun) {
      logger.info(`[dry-run] skipping extract-data-urls`);
      ctx.stats.extractDataUrls = { extracted: [], errors: [], filesTouched: 0, dryRun: true };
      return;
    }

    const cssFiles = await collectFiles(landingDir, {
      extensions: ['.css'],
      excludeDirs: IGNORE_DIRS,
    });

    const extracted = [];
    const errors = [];
    let filesTouched = 0;

    for (const file of cssFiles) {
      const raw = await fs.readFile(file, 'utf8');
      DATA_URL_RE.lastIndex = 0;
      const hits = [];
      let m;
      while ((m = DATA_URL_RE.exec(raw)) !== null) {
        hits.push({
          match: m[0],
          index: m.index,
          mime: (m[2] || '').trim().toLowerCase(),
          params: (m[3] || '').toLowerCase(),
          data: m[4] || '',
        });
      }
      if (hits.length === 0) continue;

      const cssDir = path.dirname(file);
      let out = '';
      let cursor = 0;
      let changedHere = false;

      for (const hit of hits) {
        out += raw.slice(cursor, hit.index);
        cursor = hit.index + hit.match.length;

        const spec = MIME_MAP[hit.mime];
        if (!spec) {
          errors.push({ file: toPosix(path.relative(landingDir, file)), mime: hit.mime });
          ctx.addWarning('extractDataUrls', `Unknown data: MIME "${hit.mime}" in ${toPosix(path.relative(landingDir, file))}`);
          out += hit.match;
          continue;
        }

        let buf;
        try {
          if (hit.mime === 'image/svg+xml' && !/;base64/i.test(hit.params)) {
            const txt = decodeURIComponent(hit.data.replace(/\s+/g, ''));
            buf = Buffer.from(txt, 'utf8');
          } else {
            const cleaned = cleanBase64(hit.data);
            buf = Buffer.from(cleaned, 'base64');
          }
        } catch (err) {
          errors.push({ file: toPosix(path.relative(landingDir, file)), error: err.message });
          ctx.addWarning('extractDataUrls', `Failed to decode data: URL in ${toPosix(path.relative(landingDir, file))}: ${err.message}`);
          out += hit.match;
          continue;
        }

        const hash = shortHash(hit.data);
        const fname = `inline-${hash}${spec.ext}`;
        const targetDir = path.join(landingDir, spec.folder);
        await ensureDir(targetDir);
        const targetAbs = path.join(targetDir, fname);
        try {
          await atomicWriteFile(targetAbs, buf, null);
        } catch (err) {
          errors.push({ file: toPosix(path.relative(landingDir, file)), error: err.message });
          out += hit.match;
          continue;
        }

        const rel = toPosix(path.relative(cssDir, targetAbs));
        out += `url(${rel})`;
        extracted.push({
          kind: spec.folder,
          rel: toPosix(path.relative(landingDir, targetAbs)),
          size: buf.length,
          fromCss: toPosix(path.relative(landingDir, file)),
        });
        changedHere = true;
      }
      out += raw.slice(cursor);

      if (changedHere) {
        await atomicWriteFile(file, out);
        filesTouched++;
      }
    }

    ctx.stats.extractDataUrls = { extracted, errors, filesTouched };
    logger.info(
      `extract-data-urls: extracted ${extracted.length} asset(s), errors=${errors.length}, files=${filesTouched}`,
    );
  }
}

export const __test__ = { cleanBase64, MIME_MAP };
