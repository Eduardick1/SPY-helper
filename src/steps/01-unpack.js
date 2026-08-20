import fs from 'node:fs/promises';
import path from 'node:path';
import yauzl from 'yauzl';
import iconv from 'iconv-lite';
import { Step } from '../pipeline/Step.js';
import {
  collectFiles,
  copyDir,
  ensureDir,
  exists,
  isDirectory,
  wipeContents,
} from '../utils/fs-ext.js';
import { extractMhtml } from '../utils/mhtml-unpack.js';

const COPY_EXCLUDES = ['node_modules', '.git'];
const MAX_ZIP_ENTRIES = 12000;
const MAX_ZIP_UNCOMPRESSED_BYTES = 750 * 1024 * 1024;
const MAX_ZIP_COMPRESSION_RATIO = 200;

function openZip(zipPath) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, decodeStrings: false }, (err, zip) => {
      if (err) reject(err);
      else resolve(zip);
    });
  });
}

function decodeName(buf) {
  const asUtf8 = buf.toString('utf8');
  if (!asUtf8.includes('\uFFFD')) return asUtf8;
  try {
    return iconv.decode(buf, 'cp866');
  } catch {
    return asUtf8;
  }
}

function isSafeEntryName(name) {
  if (!name) return false;
  if (name.startsWith('/') || name.startsWith('\\')) return false;
  if (/^[A-Za-z]:[\\/]/.test(name)) return false;
  const parts = name.split(/[\\/]/);
  return !parts.includes('..');
}

async function extractZip(zipPath, destDir) {
  const zip = await openZip(zipPath);
  let entryCount = 0;
  let totalBytes = 0;

  await new Promise((resolve, reject) => {
    zip.on('error', reject);
    zip.on('end', resolve);
    zip.on('entry', async (entry) => {
      try {
        const name = Buffer.isBuffer(entry.fileName)
          ? decodeName(entry.fileName)
          : entry.fileName;
        if (!isSafeEntryName(name)) {
          zip.readEntry();
          return;
        }
        if (entryCount + 1 > MAX_ZIP_ENTRIES) {
          return reject(new Error(`ZIP exceeds max entries (${MAX_ZIP_ENTRIES})`));
        }
        const uncompressedSize = Number(entry.uncompressedSize || 0);
        const compressedSize = Number(entry.compressedSize || 0);
        if (uncompressedSize > 0 && compressedSize > 0) {
          const ratio = uncompressedSize / compressedSize;
          if (ratio > MAX_ZIP_COMPRESSION_RATIO) {
            return reject(new Error(`ZIP entry compression ratio too high: ${name}`));
          }
        }
        if (totalBytes + uncompressedSize > MAX_ZIP_UNCOMPRESSED_BYTES) {
          return reject(new Error(`ZIP exceeds max uncompressed bytes (${MAX_ZIP_UNCOMPRESSED_BYTES})`));
        }
        const target = path.join(destDir, name);
        if (name.endsWith('/')) {
          await ensureDir(target);
          zip.readEntry();
          return;
        }
        await ensureDir(path.dirname(target));
        zip.openReadStream(entry, async (err, readStream) => {
          if (err) return reject(err);
          const fsMod = await import('node:fs');
          const out = fsMod.createWriteStream(target);
          readStream.on('error', reject);
          out.on('error', reject);
          out.on('close', () => {
            entryCount++;
            totalBytes += uncompressedSize;
            zip.readEntry();
          });
          readStream.pipe(out);
        });
      } catch (err) {
        reject(err);
      }
    });
    zip.readEntry();
  });

  return { entryCount, totalBytes };
}

async function flattenIfSingleFolder(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  if (entries.length === 1 && entries[0].isDirectory()) {
    const nested = path.join(dir, entries[0].name);
    const children = await fs.readdir(nested);
    for (const child of children) {
      await fs.rename(path.join(nested, child), path.join(dir, child));
    }
    await fs.rmdir(nested);
    return true;
  }
  return false;
}

async function findIndexHtml(dir) {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      if (e.isFile() && e.name.toLowerCase() === 'index.html') {
        return path.join(dir, e.name);
      }
    }
  } catch {
    /* noop */
  }
  return null;
}

async function findAnyHtml(dir) {
  const files = await collectFiles(dir, {
    extensions: ['.html', '.htm'],
    excludeDirs: COPY_EXCLUDES,
  });
  return files[0] || null;
}

async function findArchiveCandidates(dir, extensions) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const matches = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    const lower = e.name.toLowerCase();
    if (!extensions.some(ext => lower.endsWith(ext))) continue;
    const full = path.join(dir, e.name);
    const stat = await fs.stat(full);
    matches.push({ path: full, mtime: stat.mtimeMs, size: stat.size });
  }
  matches.sort((a, b) => {
    if (b.mtime !== a.mtime) return b.mtime - a.mtime;
    return a.path.localeCompare(b.path);
  });
  return matches;
}

export async function findMhtmlCandidates(dir) {
  return findArchiveCandidates(dir, ['.mhtml', '.mht']);
}

async function findZipCandidates(dir) {
  return findArchiveCandidates(dir, ['.zip']);
}

/**
 * Sanitize a raw name into a safe folder name.
 * Preserves letters/digits/underscore/dash/dot, collapses runs, trims noise.
 */
export function sanitizeProjectName(raw) {
  if (!raw) return 'landing';
  let s = String(raw).trim();
  s = s.replace(/\.(zip|mhtml|mht|tar|tar\.gz|tgz|rar|7z)$/i, '');
  s = s.replace(/[^A-Za-z0-9_\-.]+/g, '_');
  s = s.replace(/_+/g, '_');
  s = s.replace(/^[._-]+|[._-]+$/g, '');
  return s || 'landing';
}

export async function resolveSource(inputDir) {
  if (await exists(inputDir) && !(await isDirectory(inputDir))) {
    throw new Error(`Input path is not a directory: ${inputDir}`);
  }

  const mhtmls = await findMhtmlCandidates(inputDir);
  if (mhtmls.length) {
    return { kind: 'mhtml', path: mhtmls[0].path, all: mhtmls };
  }

  const zips = await findZipCandidates(inputDir);
  if (zips.length) {
    return { kind: 'zip', path: zips[0].path, all: zips };
  }

  if (await findIndexHtml(inputDir)) {
    return { kind: 'dir', path: inputDir };
  }

  const entries = await fs.readdir(inputDir, { withFileTypes: true });
  const subdirs = entries.filter(e => e.isDirectory() && !COPY_EXCLUDES.includes(e.name));
  if (subdirs.length === 1) {
    const nested = path.join(inputDir, subdirs[0].name);
    if (await findIndexHtml(nested) || await findAnyHtml(nested)) {
      return { kind: 'nested-dir', path: nested };
    }
  }

  if (await findAnyHtml(inputDir)) {
    return { kind: 'dir', path: inputDir };
  }

  throw new Error(
    `No MHTML, ZIP, or HTML found in ${inputDir}. ` +
    `Place a SpyOwl .zip, .mhtml/.mht save, or an unpacked landing (with index.html) there.`,
  );
}

/**
 * Derive the human-facing project name from the resolved source.
 * Priority: explicit CLI flag --project-name > source-derived > fallback "landing".
 */
function deriveProjectName(source, inputDir, flagName) {
  if (flagName) return sanitizeProjectName(flagName);
  if (source.kind === 'zip' || source.kind === 'mhtml') {
    return sanitizeProjectName(path.basename(source.path, path.extname(source.path)));
  }
  if (source.kind === 'nested-dir') {
    return sanitizeProjectName(path.basename(source.path));
  }
  return sanitizeProjectName(path.basename(inputDir));
}

export class UnpackStep extends Step {
  get name() { return 'unpack'; }
  get order() { return 10; }

  async run(ctx) {
    const { inputDir, outputDir } = ctx.paths;
    const { logger, flags } = ctx;

    if (!inputDir) throw new Error('UnpackStep: inputDir is not set');
    if (!outputDir) throw new Error('UnpackStep: outputDir is not set');

    await ensureDir(inputDir);

    const source = await resolveSource(inputDir);
    const projectName = deriveProjectName(source, inputDir, flags.projectName);
    ctx.paths.projectName = projectName;

    const landingDir = path.join(outputDir, projectName);

    if (source.all && source.all.length > 1) {
      const label = source.kind === 'mhtml' ? 'MHTML files' : 'ZIPs';
      ctx.addWarning('unpack', `Multiple ${label} in input/, picking newest: ${path.basename(source.path)}`);
    }

    if (flags.dryRun) {
      logger.info(`[dry-run] would populate ${landingDir} from ${source.kind} "${source.path}"`);
      ctx.paths.landingDir = landingDir;
      ctx.stats.unpack = {
        source: source.path,
        sourceKind: source.kind,
        sourceName: path.basename(source.path),
        projectName,
        path: landingDir,
        extractedFiles: 0,
        totalBytes: 0,
        dryRun: true,
      };
      return;
    }

    // Wipe the entire output on every run so behavior is predictable.
    await wipeContents(outputDir);
    await ensureDir(landingDir);

    let entryCount = 0;
    let totalBytes = 0;

    if (source.kind === 'zip') {
      logger.info(`Extracting ${path.basename(source.path)} -> ${projectName}/`);
      const res = await extractZip(source.path, landingDir);
      entryCount = res.entryCount;
      totalBytes = res.totalBytes;
      await flattenIfSingleFolder(landingDir);
    } else if (source.kind === 'mhtml') {
      logger.info(`Extracting MHTML ${path.basename(source.path)} -> ${projectName}/`);
      const res = await extractMhtml(source.path, landingDir);
      entryCount = res.entryCount;
      totalBytes = res.totalBytes;
    } else if (source.kind === 'dir' || source.kind === 'nested-dir') {
      logger.info(
        source.kind === 'nested-dir'
          ? `Copying ${path.basename(source.path)}/ -> ${projectName}/`
          : `Copying input/ -> ${projectName}/`,
      );
      await copyDir(source.path, landingDir, { excludeDirs: COPY_EXCLUDES });
      const files = await collectFiles(landingDir, { excludeDirs: COPY_EXCLUDES });
      entryCount = files.length;
      for (const f of files) {
        try {
          totalBytes += (await fs.stat(f)).size;
        } catch { /* ignore */ }
      }
    }

    const index = await findIndexHtml(landingDir);
    if (!index) {
      const any = await findAnyHtml(landingDir);
      if (!any) {
        throw new Error(`Populated landing dir contains no HTML files (source: ${source.path})`);
      }
      ctx.addWarning('unpack', `No index.html at landing root; will use ${path.relative(landingDir, any)}`);
    }

    ctx.paths.landingDir = landingDir;
    ctx.stats.unpack = {
      source: source.path,
      sourceKind: source.kind,
      sourceName: path.basename(source.path),
      projectName,
      path: landingDir,
      extractedFiles: entryCount,
      totalBytes,
    };
  }
}
