import fs from 'node:fs/promises';
import path from 'node:path';
import { ensureDir } from './fs-ext.js';

export const MAX_MHTML_PARTS = 12000;
export const MAX_MHTML_BYTES = 750 * 1024 * 1024;

export function isSafeEntryName(name) {
  if (!name) return false;
  if (name.startsWith('/') || name.startsWith('\\')) return false;
  if (/^[A-Za-z]:[\\/]/.test(name)) return false;
  const parts = name.split(/[\\/]/);
  return !parts.includes('..');
}

function normalizeNewlines(text) {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function extractBoundary(envelopeText) {
  const match = envelopeText.match(/boundary="([^"]+)"/i)
    || envelopeText.match(/boundary=([^\s;]+)/i);
  if (!match) {
    throw new Error('MHTML envelope missing multipart boundary');
  }
  return match[1];
}

function parsePartHeaders(headerText) {
  const headers = new Map();
  const lines = normalizeNewlines(headerText).split('\n');
  let currentKey = null;
  let currentValue = '';

  for (const line of lines) {
    if (/^\s/.test(line) && currentKey) {
      currentValue += ` ${line.trim()}`;
      continue;
    }
    if (currentKey) {
      headers.set(currentKey, currentValue.trim());
    }
    const idx = line.indexOf(':');
    if (idx === -1) {
      currentKey = null;
      currentValue = '';
      continue;
    }
    currentKey = line.slice(0, idx).trim().toLowerCase();
    currentValue = line.slice(idx + 1).trim();
  }
  if (currentKey) {
    headers.set(currentKey, currentValue.trim());
  }
  return headers;
}

function decodeQuotedPrintable(input) {
  const normalized = normalizeNewlines(input);
  const withoutSoftBreaks = normalized.replace(/=\n/g, '');
  const bytes = [];
  for (let i = 0; i < withoutSoftBreaks.length; i++) {
    const ch = withoutSoftBreaks[i];
    if (ch === '=' && i + 2 < withoutSoftBreaks.length) {
      const hex = withoutSoftBreaks.slice(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        bytes.push(parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    bytes.push(withoutSoftBreaks.charCodeAt(i) & 0xff);
  }
  return Buffer.from(bytes);
}

function decodePartBody(body, encoding) {
  const enc = (encoding || 'binary').toLowerCase();
  if (enc === 'base64') {
    const cleaned = body.replace(/\s+/g, '');
    return Buffer.from(cleaned, 'base64');
  }
  if (enc === 'quoted-printable') {
    return decodeQuotedPrintable(body);
  }
  return Buffer.from(body, 'latin1');
}

function normalizeContentId(raw) {
  if (!raw) return null;
  return raw.trim().replace(/^<|>$/g, '');
}

function normalizeContentLocation(raw) {
  if (!raw) return null;
  return raw.trim();
}

function normalizeUrlKey(url) {
  if (!url) return null;
  try {
    const u = new URL(url);
    const pathname = decodeURIComponent(u.pathname || '/');
    const search = u.search || '';
    return `${u.protocol}//${u.host.toLowerCase()}${pathname}${search}`.replace(/\/+$/, '') || `${u.protocol}//${u.host.toLowerCase()}/`;
  } catch {
    return url.trim();
  }
}

function guessExtension(contentType) {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('text/html')) return '.html';
  if (ct.includes('text/css')) return '.css';
  if (ct.includes('javascript')) return '.js';
  if (ct.includes('image/png')) return '.png';
  if (ct.includes('image/jpeg')) return '.jpg';
  if (ct.includes('image/webp')) return '.webp';
  if (ct.includes('image/svg')) return '.svg';
  if (ct.includes('image/gif')) return '.gif';
  if (ct.includes('font/woff2')) return '.woff2';
  if (ct.includes('font/woff')) return '.woff';
  return '';
}

function contentLocationToRelativePath(location, { isHtml = false, contentType = '', fallbackId = null } = {}) {
  const loc = normalizeContentLocation(location);
  let rel = null;

  if (loc) {
    try {
      const u = new URL(loc);
      let pathname = decodeURIComponent(u.pathname || '');
      if (pathname.startsWith('/')) pathname = pathname.slice(1);
      if (!pathname || pathname.endsWith('/')) {
        if (isHtml) return 'index.html';
        pathname = pathname ? `${pathname}index` : (fallbackId || 'part');
      }
      rel = pathname.split('/').filter(Boolean).join('/');
    } catch {
      rel = loc.replace(/^\/+/, '').split(/[?#]/)[0];
    }
  }

  if (!rel) {
    if (isHtml) return 'index.html';
    const ext = guessExtension(contentType);
    rel = `${fallbackId || 'part'}${ext || ''}`;
  }

  rel = rel.replace(/\\/g, '/');
  if (!path.extname(rel) || rel.endsWith('@mhtml.blink')) {
    const ext = guessExtension(contentType);
    if (ext) rel = `${rel}${ext}`;
  }
  if (!isSafeEntryName(rel)) return null;
  return rel;
}

function splitMhtmlParts(buffer, boundary) {
  const nl = buffer.includes(Buffer.from('\r\n')) ? '\r\n' : '\n';
  const envelopeSep = Buffer.from(`${nl}${nl}`);
  const envelopeEnd = buffer.indexOf(envelopeSep);
  if (envelopeEnd === -1) {
    throw new Error('MHTML envelope headers not found');
  }

  const bodyStart = envelopeEnd + envelopeSep.length;
  const delimiter = Buffer.from(`${nl}--${boundary}`);
  const closeDelimiter = Buffer.from(`${nl}--${boundary}--`);

  const parts = [];
  let pos = bodyStart;
  if (buffer.subarray(pos, pos + 2).equals(Buffer.from('--'))) {
    pos += 2;
    if (buffer.subarray(pos, pos + boundary.length).toString('latin1') !== boundary) {
      throw new Error('MHTML first boundary mismatch');
    }
    pos += boundary.length;
    if (buffer.subarray(pos, pos + nl.length).equals(Buffer.from(nl))) {
      pos += nl.length;
    }
  }

  while (pos < buffer.length) {
    const next = buffer.indexOf(delimiter, pos);
    const end = next === -1 ? buffer.length : next;
    const chunk = buffer.subarray(pos, end);
    if (chunk.length) parts.push(chunk);
    if (next === -1) break;
    pos = next + delimiter.length;
    if (buffer.subarray(pos, pos + 2).equals(Buffer.from('--'))) break;
    if (buffer.subarray(pos, pos + nl.length).equals(Buffer.from(nl))) {
      pos += nl.length;
    }
  }

  if (!parts.length) {
    throw new Error('MHTML contains no parts');
  }
  return parts;
}

function parseSinglePart(partBuffer) {
  const headerSep = partBuffer.indexOf(Buffer.from('\r\n\r\n'));
  const altSep = partBuffer.indexOf(Buffer.from('\n\n'));
  let splitAt = -1;
  let sepLen = 0;
  if (headerSep !== -1 && (altSep === -1 || headerSep < altSep)) {
    splitAt = headerSep;
    sepLen = 4;
  } else if (altSep !== -1) {
    splitAt = altSep;
    sepLen = 2;
  } else {
    throw new Error('MHTML part missing header/body separator');
  }

  const headerText = partBuffer.subarray(0, splitAt).toString('utf8');
  const rawBody = partBuffer.subarray(splitAt + sepLen);
  const headers = parsePartHeaders(headerText);
  const bodyText = rawBody.toString('latin1').replace(/\r\n$|\n$/, '');
  const encoding = headers.get('content-transfer-encoding') || 'binary';
  const body = decodePartBody(bodyText, encoding);

  return {
    headers,
    body,
    contentType: headers.get('content-type') || '',
    contentLocation: headers.get('content-location') || null,
    contentId: normalizeContentId(headers.get('content-id')),
  };
}

export function neutralizeBaseHref(html) {
  return html.replace(
    /<base\b[^>]*href\s*=\s*(["'])(.*?)\1[^>]*>/gi,
    '<base href="./">',
  ).replace(
    /<base\b[^>]*href\s*=\s*([^\s>]+)[^>]*>/gi,
    '<base href="./">',
  );
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function rewriteResourceReferences(text, { cidMap, urlMap }) {
  let out = text;
  for (const [cid, relPath] of cidMap.entries()) {
    const escaped = escapeRegExp(cid);
    out = out.replace(new RegExp(`cid:${escaped}`, 'gi'), relPath);
    out = out.replace(new RegExp(`cid:${escapeRegExp(`<${cid}>`)}`, 'gi'), relPath);
  }
  const urlEntries = [...urlMap.entries()].sort((a, b) => b[0].length - a[0].length);
  for (const [url, relPath] of urlEntries) {
    out = out.split(url).join(relPath);
    try {
      const u = new URL(url);
      if (u.search) {
        out = out.split(u.pathname + u.search).join(relPath);
      }
    } catch {
      /* noop */
    }
  }
  return out;
}

/**
 * Parse Chrome/Blink multipart/related MHTML and extract landing files.
 * @param {string} mhtmlPath
 * @param {string} destDir
 * @returns {Promise<{ entryCount: number, totalBytes: number, indexPath: string }>}
 */
export async function extractMhtml(mhtmlPath, destDir) {
  const buffer = await fs.readFile(mhtmlPath);
  const envelopeEnd = buffer.indexOf(Buffer.from('\r\n\r\n'));
  const altEnvelopeEnd = envelopeEnd === -1 ? buffer.indexOf(Buffer.from('\n\n')) : envelopeEnd;
  if (altEnvelopeEnd === -1) {
    throw new Error('MHTML envelope headers not found');
  }

  const envelopeText = buffer.subarray(0, altEnvelopeEnd).toString('utf8');
  const boundary = extractBoundary(envelopeText);
  const rawParts = splitMhtmlParts(buffer, boundary);

  if (rawParts.length > MAX_MHTML_PARTS) {
    throw new Error(`MHTML exceeds max parts (${MAX_MHTML_PARTS})`);
  }

  const parsedParts = rawParts.map(parseSinglePart);
  let totalBytes = 0;
  const cidMap = new Map();
  const urlMap = new Map();
  const plannedWrites = [];

  for (const part of parsedParts) {
    if (totalBytes + part.body.length > MAX_MHTML_BYTES) {
      throw new Error(`MHTML exceeds max bytes (${MAX_MHTML_BYTES})`);
    }
    totalBytes += part.body.length;

    const isHtml = part.contentType.toLowerCase().includes('text/html');
    const relPath = isHtml
      ? 'index.html'
      : contentLocationToRelativePath(part.contentLocation, {
        isHtml,
        contentType: part.contentType,
        fallbackId: part.contentId || `part-${plannedWrites.length + 1}`,
      });

    if (!relPath || !isSafeEntryName(relPath)) {
      continue;
    }

    plannedWrites.push({ relPath, body: part.body, isHtml, part });
  }

  if (!plannedWrites.some(p => p.isHtml)) {
    throw new Error('MHTML contains no text/html part');
  }

  for (const item of plannedWrites) {
    if (item.part.contentId && !item.isHtml) {
      cidMap.set(item.part.contentId, item.relPath);
    }
    if (!item.isHtml && item.part.contentLocation) {
      const loc = item.part.contentLocation.trim();
      if (!item.part.contentId && loc.startsWith('cid:')) {
        cidMap.set(loc.slice(4), item.relPath);
      }
    }
    if (item.part.contentLocation) {
      urlMap.set(normalizeUrlKey(item.part.contentLocation), item.relPath);
      urlMap.set(item.part.contentLocation.trim(), item.relPath);
    }
  }

  await ensureDir(destDir);
  let entryCount = 0;

  for (const item of plannedWrites) {
    let body = item.body;
    if (item.isHtml) {
      let html = body.toString('utf8');
      html = rewriteResourceReferences(html, { cidMap, urlMap });
      html = neutralizeBaseHref(html);
      body = Buffer.from(html, 'utf8');
    }
    const target = path.join(destDir, item.relPath);
    await ensureDir(path.dirname(target));
    await fs.writeFile(target, body);
    entryCount++;
  }

  const indexPath = path.join(destDir, 'index.html');
  return { entryCount, totalBytes, indexPath };
}

export const __test__ = {
  parsePartHeaders,
  decodePartBody,
  decodeQuotedPrintable,
  contentLocationToRelativePath,
  splitMhtmlParts,
  parseSinglePart,
  normalizeUrlKey,
  extractBoundary,
};
