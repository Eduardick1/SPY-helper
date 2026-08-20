import crypto from 'node:crypto';
import path from 'node:path';

const EXTERNAL_PROTOCOLS = /^(?:https?:)?\/\//i;
const SKIP_PROTOCOLS = /^(?:data:|mailto:|tel:|javascript:|about:|blob:|#)/i;

export function isExternalUrl(raw) {
  if (!raw) return false;
  const s = String(raw).trim();
  if (!s) return false;
  if (SKIP_PROTOCOLS.test(s)) return false;
  return EXTERNAL_PROTOCOLS.test(s);
}

export function normalizeAbsoluteUrl(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (s.startsWith('//')) return `https:${s}`;
  if (/^https?:\/\//i.test(s)) return s;
  return null;
}

/**
 * Best-effort classification by Content-Type + path extension.
 * Returns one of: 'img' (folder `images/`) | 'css' | 'js' | 'fonts' | 'video' | 'other'.
 */
export function classifyResource({ mime, urlPath }) {
  const ext = (path.extname(urlPath || '') || '').toLowerCase().replace(/\?.*$/, '');
  const m = (mime || '').toLowerCase().split(';')[0].trim();
  if (m.startsWith('image/')) return 'img';
  if (m.startsWith('video/')) return 'video';
  if (m === 'text/css') return 'css';
  if (m === 'application/javascript' || m === 'text/javascript' || m === 'application/x-javascript') return 'js';
  if (m.startsWith('font/') || m === 'application/font-woff' || m === 'application/font-woff2' || m === 'application/x-font-ttf' || m === 'application/vnd.ms-fontobject') return 'fonts';
  const by = extToKind(ext);
  return by;
}

export function extToKind(ext) {
  const e = (ext || '').toLowerCase();
  if (['.jpg', '.jpeg', '.png', '.gif', '.webp', '.svg', '.avif', '.ico', '.bmp'].includes(e)) return 'img';
  if (['.css'].includes(e)) return 'css';
  if (['.js', '.mjs', '.cjs'].includes(e)) return 'js';
  if (['.woff', '.woff2', '.ttf', '.otf', '.eot'].includes(e)) return 'fonts';
  if (['.mp4', '.webm', '.mov', '.m4v', '.ogv', '.ogg', '.mkv'].includes(e)) return 'video';
  return 'other';
}

export function extFromMime(mime) {
  const m = (mime || '').toLowerCase().split(';')[0].trim();
  const map = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/gif': '.gif',
    'image/webp': '.webp',
    'image/svg+xml': '.svg',
    'image/avif': '.avif',
    'image/x-icon': '.ico',
    'image/vnd.microsoft.icon': '.ico',
    'video/mp4': '.mp4',
    'video/webm': '.webm',
    'video/ogg': '.ogv',
    'video/quicktime': '.mov',
    'audio/mpeg': '.mp3',
    'text/css': '.css',
    'application/javascript': '.js',
    'text/javascript': '.js',
    'application/x-javascript': '.js',
    'application/json': '.json',
    'font/woff': '.woff',
    'font/woff2': '.woff2',
    'application/font-woff': '.woff',
    'application/font-woff2': '.woff2',
    'font/ttf': '.ttf',
    'font/otf': '.otf',
    'application/x-font-ttf': '.ttf',
    'application/vnd.ms-fontobject': '.eot',
  };
  return map[m] || '';
}

export function sanitizeFilename(name) {
  return (name || 'asset')
    .replace(/[^A-Za-z0-9_\-.]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 80) || 'asset';
}

export function shortHash(s, n = 8) {
  return crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, n);
}
