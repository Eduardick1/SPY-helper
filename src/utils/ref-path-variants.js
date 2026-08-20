import path from 'node:path';

function safeDecodeURIComponent(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function normalizePathish(value) {
  return String(value || '').trim().replace(/\\/g, '/');
}

function isTraversalLikeLocalRef(value) {
  const normalized = normalizePathish(value);
  if (!normalized || normalized.startsWith('/')) return false;
  return /(?:^|\/)\.\.(?:\/|$)/.test(normalized);
}

function flattenPathAlias(value) {
  const normalized = normalizePathish(value).replace(/^\/+/, '');
  if (!normalized) return '';
  const parts = normalized.split('/').filter(Boolean);
  if (!parts.length) return '';
  return parts.join('_');
}

function addVariant(out, seen, candidate) {
  const normalized = normalizePathish(candidate);
  if (!normalized) return;
  const posix = path.posix.normalize(normalized);
  if (!posix || seen.has(posix)) return;
  seen.add(posix);
  out.push(posix);
}

function addSourceVariants(out, seen, source, includeFlatten) {
  addVariant(out, seen, source);
  addVariant(out, seen, String(source || '').replace(/^\.\//, ''));
  const shouldFlatten = includeFlatten === true
    || (includeFlatten !== false && isTraversalLikeLocalRef(source));
  if (shouldFlatten) {
    addVariant(out, seen, flattenPathAlias(source));
  }
}

/**
 * Build local-ref path variants that can map to the same copied asset:
 * - raw path as written in markup/CSS/JS
 * - decoded URI variant (e.g. `%2E%2E%2Fupload/...`)
 * - flattened alias (`../upload/a.png` -> `.._upload_a.png`) for traversal-like local refs
 */
export function localRefPathVariants(pathPart, options = {}) {
  const includeFlatten = options.includeFlatten;
  const raw = normalizePathish(pathPart);
  if (!raw) return [];
  const out = [];
  const seen = new Set();

  addSourceVariants(out, seen, raw, includeFlatten);
  const decoded = safeDecodeURIComponent(raw);
  if (decoded !== raw) {
    addSourceVariants(out, seen, decoded, includeFlatten);
  }
  return out;
}

