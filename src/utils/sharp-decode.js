import sharp from 'sharp';

/**
 * Opens a filesystem path or image buffer in Sharp with `failOn: 'none'` so libspng metadata
 * warnings on some external PNGs do not abort decode/encode (WebP conversion, responsive variants).
 *
 * @param {string | Buffer} input absolute/relative path or raw image bytes
 * @returns {import('sharp').Sharp}
 */
export function openRasterForDecode(input) {
  return sharp(input, { failOn: 'none' });
}
