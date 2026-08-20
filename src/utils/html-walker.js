import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteFile, collectFiles, relPath } from './fs-ext.js';
import { loadHtml, renderHtml } from './html-parser.js';

const DEFAULT_EXCLUDE = ['node_modules', '.git'];

/**
 * Apply a transform function to every HTML file under `root`.
 *
 *   transform($, meta) -> boolean | void
 *     Return true to signal the file was modified and should be re-written.
 *     Returning nothing/false leaves the file on disk untouched.
 *
 * meta = { filePath, relPath, root }
 */
export async function transformHtmlFiles(root, transform, { excludeDirs = DEFAULT_EXCLUDE } = {}) {
  const files = await collectFiles(root, {
    extensions: ['.html', '.htm'],
    excludeDirs,
  });
  const results = [];
  for (const file of files) {
    const html = await fs.readFile(file, 'utf8');
    const $ = loadHtml(html);
    const changed = await transform($, { filePath: file, relPath: relPath(root, file), root });
    if (changed) {
      await atomicWriteFile(file, renderHtml($));
    }
    results.push({ file, relPath: relPath(root, file), changed: !!changed });
  }
  return results;
}

/**
 * Apply a text transform to every file matching the given extensions.
 *
 *   transform(content, meta) -> { content: string, changed: boolean }
 */
export async function transformTextFiles(
  root,
  extensions,
  transform,
  { excludeDirs = DEFAULT_EXCLUDE } = {},
) {
  const files = await collectFiles(root, { extensions, excludeDirs });
  const results = [];
  for (const file of files) {
    let raw;
    try {
      raw = await fs.readFile(file, 'utf8');
    } catch {
      continue;
    }
    const { content, changed } = await transform(raw, {
      filePath: file,
      relPath: relPath(root, file),
      root,
      ext: path.extname(file).toLowerCase(),
    });
    if (changed && content !== undefined) {
      await atomicWriteFile(file, content);
    }
    results.push({ file, relPath: relPath(root, file), changed: !!changed });
  }
  return results;
}

export { DEFAULT_EXCLUDE };
