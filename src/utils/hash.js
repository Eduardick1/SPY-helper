import crypto from 'node:crypto';

const KNOWN_TRACKER_TOKENS = [
  'fbq', 'gtag', 'dataLayer', '_paq', 'ym', 'yaCounter',
  'hj', 'clarity', '_hsq', 'ga', 'ttq', 'twq',
  'criteo_q', '_tfa', '_hbq', '_comscore', '_statcounter',
  'VK.Retargeting', '_linkedin_partner_id',
];

function sha1(s) {
  return crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
}

function hostnameOf(src) {
  if (!src) return null;
  try {
    const url = new URL(src, 'http://_placeholder/');
    if (url.hostname === '_placeholder') return null;
    return url.hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Extract identifier tokens from inline JS code that are useful for matching
 * semantically equivalent scripts (FB Pixel / GTM / Yandex.Metrika / etc.).
 */
function tokenize(code) {
  if (!code) return [];
  const tokens = new Set();
  const re = /\b([A-Za-z_][A-Za-z0-9_.]{1,40})\b/g;
  let m;
  while ((m = re.exec(code)) !== null) {
    const t = m[1];
    if (KNOWN_TRACKER_TOKENS.some(k => t === k || t.startsWith(`${k}.`))) {
      tokens.add(t.split('.')[0]);
    }
  }
  return [...tokens].sort();
}

/**
 * Fingerprint a <script> element for semantic deduplication.
 *   kind    - 'src' | 'inline'
 *   host    - hostname for src scripts
 *   tokens  - sorted unique tracker identifiers for inline scripts
 */
export function scriptFingerprint($, el) {
  const src = $(el).attr('src');
  if (src) {
    const host = hostnameOf(src);
    return sha1(`src|${host || src.trim()}`);
  }
  const tokens = tokenize($(el).html() || '');
  if (tokens.length === 0) return null; // nothing semantic to match
  return sha1(`inline|${tokens.join(',')}`);
}

/**
 * Fingerprint a <link> (e.g. preconnect/prefetch) by rel+href hostname.
 */
export function linkFingerprint($, el) {
  const href = $(el).attr('href');
  const rel = ($(el).attr('rel') || '').trim().toLowerCase();
  if (!href || !rel) return null;
  const host = hostnameOf(href);
  return sha1(`link|${rel}|${host || href.trim()}`);
}
