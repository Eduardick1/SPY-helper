import fs from 'node:fs/promises';
import path from 'node:path';
import { Step } from '../pipeline/Step.js';
import { atomicWriteFile, collectFiles, isFile } from '../utils/fs-ext.js';

const IGNORE_DIRS = ['node_modules', '.git', '__MACOSX'];
const FACE_RE = /@font-face\s*\{[^}]*\}/gi;
const URL_RE = /url\(\s*(['"]?)([^'")]+?)\1\s*\)/gi;
const FAMILY_RE = /font-family\s*:\s*(['"]?)([^'"};]+)\1/i;
const FONT_DISPLAY_RE = /font-display\s*:/i;

/**
 * Insert `font-display: swap` before the @font-face closing `}` so the last
 * `src: ... format(...)` line stays valid (see glyphicons: format("svg") }).
 */
function ensureFontDisplay(block) {
  if (FONT_DISPLAY_RE.test(block)) return block;
  const trimmed = block.replace(/\s+$/g, '');
  if (!trimmed.endsWith('}')) return block;
  const withoutClose = trimmed.slice(0, -1).trimEnd();
  const needsSemi = !/;\s*$/.test(withoutClose);
  const insert = needsSemi ? '; font-display: swap;' : ' font-display: swap;';
  return withoutClose + insert + '}';
}

function stripQueryHash(s) {
  const q = s.indexOf('?');
  const h = s.indexOf('#');
  let cut = Infinity;
  if (q !== -1) cut = Math.min(cut, q);
  if (h !== -1) cut = Math.min(cut, h);
  return Number.isFinite(cut) ? s.slice(0, cut) : s;
}

function isRemote(u) {
  return /^https?:\/\//i.test(u) || u.startsWith('//');
}

function isData(u) {
  return /^data:/i.test(u);
}

/**
 * For a single @font-face block, return:
 *   - { keepBlock: false }  — nothing valid, drop the whole block
 *   - { keepBlock: true,  replacedBlock: string, removedUrls: N }
 */
async function inspectFace(block, cssDir) {
  const urls = [];
  URL_RE.lastIndex = 0;
  let m;
  while ((m = URL_RE.exec(block)) !== null) {
    urls.push({ match: m[0], quote: m[1], raw: m[2] });
  }

  if (urls.length === 0) {
    // @font-face without any url() is weird — drop to be safe.
    return { keepBlock: false, removedUrls: 0, brokenUrls: [] };
  }

  const decisions = [];
  let hasValid = false;
  for (const u of urls) {
    if (isData(u.raw) || isRemote(u.raw)) {
      decisions.push({ ...u, valid: true });
      hasValid = true;
      continue;
    }
    const cleaned = stripQueryHash(u.raw).replace(/\\/g, '/');
    const abs = path.resolve(cssDir, cleaned);
    const exists = await isFile(abs);
    decisions.push({ ...u, valid: exists });
    if (exists) hasValid = true;
  }

  if (!hasValid) {
    return {
      keepBlock: false,
      removedUrls: decisions.length,
      brokenUrls: decisions.map(d => d.raw),
    };
  }

  // Remove broken urls inline. The src declaration may contain multiple
  // `url(...) format(...)` pairs separated by commas — we only remove the
  // bad `url(...)` tokens and let CSS parser handle the rest.
  let replaced = block;
  const brokenUrls = [];
  for (const d of decisions) {
    if (d.valid) continue;
    brokenUrls.push(d.raw);
    // Replace `url(...)` plus an optional following `format(...)` and the
    // comma/space preceding it to keep the src list syntactically valid.
    const escaped = d.match.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const cleanupRe = new RegExp(
      `(?:,\\s*)?${escaped}(?:\\s*format\\([^)]*\\))?(?:\\s*,)?`,
      'gi',
    );
    replaced = replaced.replace(cleanupRe, (match) => {
      // If the match starts with comma, drop it entirely; otherwise drop but
      // leave the trailing comma if any.
      if (match.startsWith(',')) return '';
      if (match.endsWith(',')) return '';
      return '';
    });
  }

  // Normalize double-commas and trailing commas produced by removals.
  replaced = replaced.replace(/,\s*,/g, ',');
  replaced = replaced.replace(/:\s*,/g, ': ');
  replaced = replaced.replace(/,\s*;/g, ';');

  return {
    keepBlock: true,
    replacedBlock: replaced,
    removedUrls: brokenUrls.length,
    brokenUrls,
  };
}

export class CssCleanFontsStep extends Step {
  get name() { return 'css-clean-fonts'; }
  get order() { return 53; }

  async run(ctx) {
    const { landingDir } = ctx.paths;
    const { logger, flags } = ctx;
    if (!landingDir) throw new Error('CssCleanFontsStep: landingDir is not set');

    if (flags.dryRun) {
      logger.info(`[dry-run] skipping css-clean-fonts`);
      ctx.stats.cssCleanFonts = { removedFaces: 0, removedUrls: 0, filesTouched: 0, dryRun: true };
      return;
    }

    const cssFiles = await collectFiles(landingDir, {
      extensions: ['.css'],
      excludeDirs: IGNORE_DIRS,
    });

    let removedFaces = 0;
    let removedUrls = 0;
    let filesTouched = 0;
    const removedFamilies = [];

    for (const file of cssFiles) {
      const raw = await fs.readFile(file, 'utf8');
      const cssDir = path.dirname(file);
      FACE_RE.lastIndex = 0;
      const matches = [];
      let m;
      while ((m = FACE_RE.exec(raw)) !== null) {
        matches.push({ match: m[0], index: m.index });
      }
      if (matches.length === 0) continue;

      let out = '';
      let cursor = 0;
      let changedHere = false;

      for (const hit of matches) {
        out += raw.slice(cursor, hit.index);
        cursor = hit.index + hit.match.length;

        const inspect = await inspectFace(hit.match, cssDir);
        const familyMatch = hit.match.match(FAMILY_RE);
        const family = familyMatch ? familyMatch[2].trim() : '(unknown)';

        if (!inspect.keepBlock) {
          removedFaces++;
          removedUrls += inspect.removedUrls || 0;
          removedFamilies.push({ family, file: path.relative(landingDir, file).split(path.sep).join('/') });
          changedHere = true;
          // Drop by emitting nothing + trim one surrounding newline.
          continue;
        }
        if (inspect.removedUrls > 0) {
          removedUrls += inspect.removedUrls;
          out += ensureFontDisplay(inspect.replacedBlock);
          changedHere = true;
        } else {
          const nextBlock = ensureFontDisplay(hit.match);
          if (nextBlock !== hit.match) changedHere = true;
          out += nextBlock;
        }
      }
      out += raw.slice(cursor);

      if (changedHere) {
        // Collapse empty runs left by removal.
        out = out.replace(/\n{3,}/g, '\n\n');
        await atomicWriteFile(file, out);
        filesTouched++;
      }
    }

    if (removedFamilies.length) {
      for (const r of removedFamilies) {
        ctx.addWarning('cssCleanFonts', `Removed @font-face "${r.family}" from ${r.file} (all local src missing)`);
      }
    }

    ctx.stats.cssCleanFonts = {
      removedFaces,
      removedUrls,
      filesTouched,
      removedFamilies,
    };
    logger.info(
      `css-clean-fonts: removed ${removedFaces} @font-face block(s), ${removedUrls} broken url(s), files=${filesTouched}`,
    );
  }
}

export const __test__ = { inspectFace, ensureFontDisplay };
