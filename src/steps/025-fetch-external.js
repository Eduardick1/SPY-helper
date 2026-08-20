import fs from 'node:fs/promises';
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import { Step } from '../pipeline/Step.js';
import { loadHtml, renderHtml } from '../utils/html-parser.js';
import {
  atomicWriteFile,
  collectFiles,
  ensureDir,
} from '../utils/fs-ext.js';
import {
  classifyResource,
  extFromMime,
  extToKind,
  isExternalUrl,
  normalizeAbsoluteUrl,
  sanitizeFilename,
  shortHash,
} from '../utils/url-ext.js';

const OUR_MARKER = 'data-spyowl-our';
const FETCH_TIMEOUT_MS = 15000;
const MAX_RETRIES = 2;
const MAX_REDIRECTS = 4;
const MAX_FETCH_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_FETCH_BYTES = 75 * 1024 * 1024;
const FOLDERS = { img: 'images', css: 'css', js: 'js', fonts: 'fonts', video: 'video' };

/** Max CSS dequeue ops — guards pathological @import graphs while allowing deep chains. */
const MAX_CSS_DEQUEUE = 2000;

const URL_ATTRS = [
  { sel: 'script[src]', attr: 'src' },
  { sel: 'link[href]', attr: 'href' },
  { sel: 'img[src]', attr: 'src' },
  { sel: 'img[data-src]', attr: 'data-src' },
  { sel: 'source[src]', attr: 'src' },
  { sel: 'video[src]', attr: 'src' },
  { sel: 'video[poster]', attr: 'poster' },
  { sel: 'audio[src]', attr: 'src' },
  { sel: 'iframe[src]', attr: 'src' },
  { sel: 'embed[src]', attr: 'src' },
  { sel: 'object[data]', attr: 'data' },
  { sel: 'use[href]', attr: 'href' },
  { sel: 'image[href]', attr: 'href' },
];

const SRCSET_SELECTORS = [
  { sel: 'img[srcset]', attr: 'srcset' },
  { sel: 'source[srcset]', attr: 'srcset' },
];

function parseSrcset(value) {
  // "url 1x, url2 2x" — returns [{ url, suffix }]
  if (!value) return [];
  return value.split(',').map(p => p.trim()).filter(Boolean).map(part => {
    const space = part.indexOf(' ');
    if (space === -1) return { url: part, suffix: '' };
    return { url: part.slice(0, space), suffix: part.slice(space) };
  });
}

function serializeSrcset(items) {
  return items.map(i => i.suffix ? `${i.url}${i.suffix}` : i.url).join(', ');
}

async function fetchOnce(url, signal) {
  let currentUrl = url;
  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount++) {
    await assertUrlAllowed(currentUrl);
    const res = await fetch(currentUrl, {
      redirect: 'manual',
      signal,
      headers: { 'user-agent': 'landing-processor/fetch-external' },
    });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers.get('location');
      if (!location) throw new Error('Redirect without location header');
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
    await assertUrlAllowed(res.url || currentUrl);
    const buf = await readResponseWithLimit(res, MAX_FETCH_BYTES);
    const mime = res.headers.get('content-type') || '';
    return { buf, mime };
  }
  throw new Error(`Too many redirects (${MAX_REDIRECTS})`);
}

async function readResponseWithLimit(res, maxBytes) {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      throw new Error(`Response exceeds max fetch bytes (${maxBytes})`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

async function assertUrlAllowed(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error(`Blocked protocol: ${url.protocol}`);
  }
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local')) {
    throw new Error(`Blocked host: ${host}`);
  }
  if (isPrivateIp(host)) {
    throw new Error(`Blocked private host: ${host}`);
  }
  const records = await dns.lookup(host, { all: true, verbatim: true });
  if (!records.length) {
    throw new Error(`DNS resolved no addresses: ${host}`);
  }
  for (const rec of records) {
    if (isPrivateIp(rec.address)) {
      throw new Error(`Blocked private target address: ${rec.address}`);
    }
  }
}

function isPrivateIp(ip) {
  const family = net.isIP(ip);
  if (family === 4) {
    const parts = ip.split('.').map(Number);
    if (parts.some(n => Number.isNaN(n))) return true;
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    return false;
  }
  if (family === 6) {
    const v = ip.toLowerCase();
    return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80:');
  }
  return false;
}

async function fetchWithRetry(url) {
  let lastErr;
  for (let i = 0; i <= MAX_RETRIES; i++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetchOnce(url, controller.signal);
      clearTimeout(timer);
      return res;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
    }
  }
  throw lastErr;
}

function decideFilename(absUrl, mime) {
  let urlObj;
  try {
    urlObj = new URL(absUrl);
  } catch {
    return `asset_${shortHash(absUrl)}`;
  }
  const baseName = sanitizeFilename(path.basename(urlObj.pathname) || 'asset');
  const hashPart = shortHash(absUrl);
  const extFromPath = path.extname(baseName);
  const extGuess = extFromPath || extFromMime(mime) || '';
  const stem = extFromPath ? baseName.slice(0, -extFromPath.length) : baseName;
  return `${stem}_${hashPart}${extGuess}`;
}

function pickFolder(mime, absUrl) {
  let urlPath = '';
  try { urlPath = new URL(absUrl).pathname; } catch { /* ignore */ }
  const kind = classifyResource({ mime, urlPath });
  if (kind === 'other') {
    const ext = path.extname(urlPath);
    const byExt = extToKind(ext);
    if (byExt !== 'other') return FOLDERS[byExt];
    return null; // unknown — leave external ref untouched
  }
  return FOLDERS[kind] || null;
}

/**
 * Core downloader with URL → local-path caching so the same URL fetched from
 * multiple places maps to the same local file.
 */
class Downloader {
  constructor(landingDir, logger) {
    this.landingDir = landingDir;
    this.logger = logger;
    this.cache = new Map(); // absUrl -> { localAbs, localRel, size, mime } | 'error'
    this.errors = [];
    this.downloaded = [];
    this.totalDownloadedBytes = 0;
  }

  /** Returns a landingDir-relative POSIX path or null on failure/unknown type. */
  async resolve(rawUrl) {
    const abs = normalizeAbsoluteUrl(rawUrl);
    if (!abs) return null;
    if (this.cache.has(abs)) {
      const v = this.cache.get(abs);
      return v === 'error' ? null : v.localRel;
    }
    try {
      const { buf, mime } = await fetchWithRetry(abs);
      const folder = pickFolder(mime, abs);
      if (!folder) {
        this.cache.set(abs, 'error');
        this.errors.push({ url: abs, error: 'unknown resource type (skipped)' });
        return null;
      }
      const dir = path.join(this.landingDir, folder);
      await ensureDir(dir);
      const filename = decideFilename(abs, mime);
      const localAbs = path.join(dir, filename);
      if (this.totalDownloadedBytes + buf.length > MAX_TOTAL_FETCH_BYTES) {
        throw new Error(`Total downloaded bytes limit exceeded (${MAX_TOTAL_FETCH_BYTES})`);
      }
      await atomicWriteFile(localAbs, buf, null);
      const localRel = `${folder}/${filename}`;
      const entry = { localAbs, localRel, size: buf.length, mime };
      this.cache.set(abs, entry);
      this.totalDownloadedBytes += buf.length;
      this.downloaded.push({ url: abs, rel: localRel, size: buf.length });
      return localRel;
    } catch (err) {
      this.cache.set(abs, 'error');
      this.errors.push({ url: abs, error: err.message });
      return null;
    }
  }
}

async function processHtmlFile(file, landingDir, downloader) {
  const raw = await fs.readFile(file, 'utf8');
  const $ = loadHtml(raw);
  let changed = false;
  const fileDir = path.dirname(file);

  for (const { sel, attr } of URL_ATTRS) {
    const elements = $(sel).toArray();
    for (const el of elements) {
      if ($(el).attr(OUR_MARKER) !== undefined) continue;
      const value = $(el).attr(attr);
      if (!isExternalUrl(value)) continue;
      const localRel = await downloader.resolve(value);
      if (!localRel) continue;
      const localAbs = path.join(landingDir, localRel);
      const rewrite = path.relative(fileDir, localAbs).split(path.sep).join('/');
      $(el).attr(attr, rewrite);
      changed = true;
    }
  }

  for (const { sel, attr } of SRCSET_SELECTORS) {
    const elements = $(sel).toArray();
    for (const el of elements) {
      if ($(el).attr(OUR_MARKER) !== undefined) continue;
      const items = parseSrcset($(el).attr(attr) || '');
      let itemsChanged = false;
      for (const item of items) {
        if (!isExternalUrl(item.url)) continue;
        const localRel = await downloader.resolve(item.url);
        if (!localRel) continue;
        const localAbs = path.join(landingDir, localRel);
        item.url = path.relative(fileDir, localAbs).split(path.sep).join('/');
        itemsChanged = true;
      }
      if (itemsChanged) {
        $(el).attr(attr, serializeSrcset(items));
        changed = true;
      }
    }
  }

  if (changed) {
    await atomicWriteFile(file, renderHtml($));
  }
  return changed;
}

const CSS_URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
const CSS_IMPORT_RE = /@import\s+(?:url\(\s*(['"]?)([^'")]+)\1\s*\)|(['"])([^'"]+)\3)/gi;

async function processCssFile(file, landingDir, downloader) {
  const raw = await fs.readFile(file, 'utf8');
  const fileDir = path.dirname(file);
  let changed = false;

  async function rewriteAsync(content, re, urlGroupIndex) {
    const matches = [];
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(content)) !== null) {
      matches.push({ match: m[0], url: m[urlGroupIndex], index: m.index });
    }
    if (matches.length === 0) return content;
    let out = '';
    let cursor = 0;
    for (const hit of matches) {
      out += content.slice(cursor, hit.index);
      cursor = hit.index + hit.match.length;
      if (!isExternalUrl(hit.url)) {
        out += hit.match;
        continue;
      }
      const localRel = await downloader.resolve(hit.url);
      if (!localRel) {
        out += hit.match;
        continue;
      }
      const localAbs = path.join(landingDir, localRel);
      const rewrite = path.relative(fileDir, localAbs).split(path.sep).join('/');
      const replaced = hit.match.replace(hit.url, rewrite);
      out += replaced;
      changed = true;
    }
    out += content.slice(cursor);
    return out;
  }

  let next = await rewriteAsync(raw, CSS_URL_RE, 2);
  // For @import: url group 2 or quoted group 4 — handle separately
  const importMatches = [];
  let mm;
  CSS_IMPORT_RE.lastIndex = 0;
  while ((mm = CSS_IMPORT_RE.exec(next)) !== null) {
    const url = mm[2] || mm[4];
    if (!url) continue;
    importMatches.push({ match: mm[0], url, index: mm.index });
  }
  if (importMatches.length) {
    let out = '';
    let cursor = 0;
    for (const hit of importMatches) {
      out += next.slice(cursor, hit.index);
      cursor = hit.index + hit.match.length;
      if (!isExternalUrl(hit.url)) {
        out += hit.match;
        continue;
      }
      const localRel = await downloader.resolve(hit.url);
      if (!localRel) {
        out += hit.match;
        continue;
      }
      const localAbs = path.join(landingDir, localRel);
      const rewrite = path.relative(fileDir, localAbs).split(path.sep).join('/');
      out += hit.match.replace(hit.url, rewrite);
      changed = true;
    }
    out += next.slice(cursor);
    next = out;
  }

  if (changed) {
    await atomicWriteFile(file, next);
  }
  return changed;
}

export class FetchExternalStep extends Step {
  get name() { return 'fetch-external'; }
  get order() { return 25; }

  async isEnabled(ctx) {
    return !ctx.flags.skipFetchExternal;
  }

  async run(ctx) {
    const { landingDir } = ctx.paths;
    const { logger, flags } = ctx;
    if (!landingDir) throw new Error('FetchExternalStep: landingDir is not set');

    if (flags.dryRun) {
      logger.info(`[dry-run] skipping external fetch`);
      ctx.stats.fetchExternal = { downloaded: [], errors: [], filesTouched: 0, dryRun: true };
      return;
    }

    const downloader = new Downloader(landingDir, logger);
    const htmlFiles = await collectFiles(landingDir, { extensions: ['.html', '.htm'] });
    const cssBeforeHtml = await collectFiles(landingDir, { extensions: ['.css'] });

    let filesTouched = 0;
    for (const file of htmlFiles) {
      const changed = await processHtmlFile(file, landingDir, downloader);
      if (changed) filesTouched++;
    }
    // CSS may appear from <link> downloads and from @import resolution. Process in a
    // queue: each processCssFile can write new .css files (e.g. Google Fonts responses)
    // that must then run through url() rewriting (fonts.gstatic.com, etc.).
    const allCssAfterHtml = await collectFiles(landingDir, { extensions: ['.css'] });
    const seenBeforeHtml = new Set(cssBeforeHtml.map(p => path.resolve(p)));
    const initialCssOrder = [
      ...cssBeforeHtml,
      ...allCssAfterHtml.filter(p => !seenBeforeHtml.has(path.resolve(p))),
    ];

    const processedCss = new Set();
    const queue = [...initialCssOrder];
    let dequeueCount = 0;

    while (queue.length > 0 && dequeueCount < MAX_CSS_DEQUEUE) {
      dequeueCount++;
      const file = queue.shift();
      const resolved = path.resolve(file);
      if (processedCss.has(resolved)) continue;
      processedCss.add(resolved);

      const changed = await processCssFile(file, landingDir, downloader);
      if (changed) filesTouched++;

      const allCssNow = await collectFiles(landingDir, { extensions: ['.css'] });
      for (const p of allCssNow) {
        const rp = path.resolve(p);
        if (!processedCss.has(rp)) queue.push(p);
      }
    }

    if (queue.length > 0 && dequeueCount >= MAX_CSS_DEQUEUE) {
      const msg = `CSS external fetch queue hit safety cap (${MAX_CSS_DEQUEUE}); remaining file(s) not drained`;
      logger?.warn?.(msg);
      ctx.addWarning('fetch-external', msg);
    }

    for (const e of downloader.errors) {
      ctx.addWarning('fetch-external', `Could not fetch ${e.url}: ${e.error}`);
    }

    ctx.stats.fetchExternal = {
      downloaded: downloader.downloaded.map(d => ({
        url: d.url,
        rel: d.rel,
        size: d.size,
      })),
      errors: downloader.errors,
      filesTouched,
    };
    logger.info(
      `Fetched ${downloader.downloaded.length} external asset(s), ` +
      `${downloader.errors.length} error(s), ${filesTouched} file(s) rewritten`,
    );
  }
}

// Exposed for tests.
export const __test__ = {
  parseSrcset,
  serializeSrcset,
  decideFilename,
  pickFolder,
  isPrivateIp,
  assertUrlAllowed,
};
