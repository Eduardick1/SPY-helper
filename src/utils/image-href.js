import path from 'node:path';

/**
 * Document-relative `href` for `<link rel="preload">` (e.g. `./images/hero.webp`).
 */
export function formatPreloadHref(landingDir, htmlFileAbs, assetAbs) {
  const land = path.resolve(landingDir);
  const asset = path.resolve(assetAbs);
  if (!asset.startsWith(land)) return null;
  const fileDir = path.dirname(htmlFileAbs);
  let relFile = path.relative(fileDir, asset).split(path.sep).join('/');
  if (!relFile || relFile.startsWith('..')) return null;
  if (!relFile.startsWith('.')) relFile = `./${relFile}`;
  return relFile;
}
