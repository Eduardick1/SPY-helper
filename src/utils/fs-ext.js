import fs from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export async function isDirectory(p) {
  try {
    const s = await fs.stat(p);
    return s.isDirectory();
  } catch {
    return false;
  }
}

export async function isFile(p) {
  try {
    const s = await fs.stat(p);
    return s.isFile();
  } catch {
    return false;
  }
}

export async function ensureDir(p) {
  await fs.mkdir(p, { recursive: true });
}

/**
 * Recursively walk a directory and yield absolute file paths.
 * `excludeDirs` is a list of directory names to skip (case-sensitive).
 */
export async function* walk(root, { excludeDirs = [] } = {}) {
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (excludeDirs.includes(entry.name)) continue;
        stack.push(full);
      } else if (entry.isFile()) {
        yield full;
      }
    }
  }
}

/**
 * Collect all files matching optional extension filter.
 */
export async function collectFiles(root, { extensions, excludeDirs } = {}) {
  const out = [];
  for await (const file of walk(root, { excludeDirs })) {
    if (!extensions || extensions.includes(path.extname(file).toLowerCase())) {
      out.push(file);
    }
  }
  out.sort((a, b) => a.localeCompare(b));
  return out;
}

/**
 * Copy a whole directory tree. Skips names listed in excludeDirs.
 */
export async function copyDir(src, dest, { excludeDirs = [] } = {}) {
  await ensureDir(dest);
  const entries = await fs.readdir(src, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.isDirectory() && excludeDirs.includes(entry.name)) continue;
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDir(s, d, { excludeDirs });
    } else if (entry.isFile()) {
      await fs.copyFile(s, d);
    } else if (entry.isSymbolicLink()) {
      const link = await fs.readlink(s);
      try {
        await fs.symlink(link, d);
      } catch {
        await fs.copyFile(s, d);
      }
    }
  }
}

/**
 * Remove every child of `dir` while keeping `dir` itself intact.
 * Safe for bind-mounted volumes (the mount point is preserved).
 * Creates `dir` if it does not exist.
 */
export async function wipeContents(dir) {
  await ensureDir(dir);
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    await fs.rm(full, { recursive: true, force: true });
  }
}

/**
 * Atomic file write: write to a temp file in the same dir, then rename.
 */
export async function atomicWriteFile(filePath, data, encoding = 'utf8') {
  const dir = path.dirname(filePath);
  await ensureDir(dir);
  const tmp = path.join(
    dir,
    `.${path.basename(filePath)}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  await fs.writeFile(tmp, data, encoding);
  await fs.rename(tmp, filePath);
}

/**
 * Sum up file sizes under a directory, grouped by extension.
 */
export async function sizeReportByExt(root, { excludeDirs } = {}) {
  const totals = {};
  let total = 0;
  for await (const file of walk(root, { excludeDirs })) {
    try {
      const s = await fs.stat(file);
      const ext = path.extname(file).toLowerCase() || '.other';
      totals[ext] = (totals[ext] || 0) + s.size;
      total += s.size;
    } catch {
      /* skip */
    }
  }
  return { byExt: totals, total };
}

/**
 * Best-effort file read-to-string with encoding fallback.
 */
export async function readText(file, encoding = 'utf8') {
  return fs.readFile(file, encoding);
}

/**
 * Hash a buffer or string with sha1 (for semantic fingerprints).
 */
export function hashString(data) {
  return crypto.createHash('sha1').update(data).digest('hex');
}

/**
 * Simple path normalization relative to the landing root with forward slashes.
 */
export function relPath(root, file) {
  return path.relative(root, file).split(path.sep).join('/');
}

/**
 * Returns true when candidate path is located inside root (or equals root).
 */
export function isWithinRoot(root, candidate) {
  const rootAbs = path.resolve(root);
  const candidateAbs = path.resolve(candidate);
  const rel = path.relative(rootAbs, candidateAbs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Resolve a raw path relative to base/root and ensure it does not escape root.
 */
export function safeResolveWithinRoot(root, base, rawPath) {
  const clean = String(rawPath || '').replace(/\\/g, '/');
  const origin = clean.startsWith('/') ? path.resolve(root) : path.resolve(base);
  const abs = path.resolve(origin, clean.replace(/^\//, ''));
  return isWithinRoot(root, abs) ? abs : null;
}

/**
 * Format a byte size as a human-friendly string.
 */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '?';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let size = bytes / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  return `${size.toFixed(size >= 100 ? 0 : size >= 10 ? 1 : 2)} ${units[unit]}`;
}

export { createReadStream, createWriteStream };
