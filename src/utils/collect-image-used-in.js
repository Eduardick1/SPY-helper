import fs from 'node:fs/promises';
import path from 'node:path';
import { collectFiles } from './fs-ext.js';

const IGNORE_DIRS = ['node_modules', '.git', '__MACOSX'];

function toPosix(p) {
  return p.split(path.sep).join('/');
}

/**
 * Heuristic: does `raw` (full file text) reference landing-relative `oldRelPosix`
 * from a file at `referrerRelPosix`? Intentionally conservative (may miss obscure encodings).
 * Used only for `usedIn` metadata before URL rewrites run.
 */
export function sourceLikelyReferencesPath(raw, referrerRelPosix, oldRelPosix) {
  const old = String(oldRelPosix).split(path.sep).join('/');
  if (!old) return false;
  const win = old.split('/').join('\\');
  if (raw.includes(old) || raw.includes(win)) return true;

  const dir = path.posix.dirname(referrerRelPosix);
  const relFromReferrer = dir === '.' || dir === ''
    ? old
    : path.posix.relative(dir, old);
  const candidates = new Set([
    `./${old}`,
    `./${relFromReferrer}`,
    `/${old}`,
    old.startsWith('./') ? old : `./${old}`,
  ]);
  for (const c of candidates) {
    if (!c || c === '.') continue;
    if (raw.includes(c)) return true;
    if (raw.includes(c.split('/').join('\\'))) return true;
  }
  return false;
}

/**
 * @param {string} landingDir
 * @param {Iterable<string>} oldRelPosixList landing-relative posix paths (e.g. images/a.jpg)
 * @returns {Promise<Map<string, string[]>>} old path → sorted unique referrer files (posix, from landing root)
 */
export async function collectUsedInByOldPath(landingDir, oldRelPosixList) {
  const olds = [...new Set([...oldRelPosixList].map((p) => toPosix(p)))];
  const map = new Map(olds.map((o) => [o, new Set()]));

  const files = await collectFiles(landingDir, {
    extensions: ['.html', '.htm', '.css', '.js', '.mjs'],
    excludeDirs: [...IGNORE_DIRS],
  });

  for (const file of files) {
    const raw = await fs.readFile(file, 'utf8');
    const referrerRelPosix = toPosix(path.relative(landingDir, file));
    for (const old of olds) {
      if (sourceLikelyReferencesPath(raw, referrerRelPosix, old)) {
        map.get(old).add(referrerRelPosix);
      }
    }
  }

  const out = new Map();
  for (const [old, set] of map) {
    out.set(old, [...set].sort());
  }
  return out;
}
