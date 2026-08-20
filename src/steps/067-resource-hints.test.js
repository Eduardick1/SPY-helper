import { describe, it, expect } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { loadHtml } from '../utils/html-parser.js';
import {
  normalizePreconnectOrigins,
  pickLcpLocalImg,
  toRootHref,
  imgExcludedFromLcp,
} from './067-resource-hints.js';
import { formatPreloadHref } from '../utils/image-href.js';

describe('normalizePreconnectOrigins', () => {
  it('dedupes by origin (case-insensitive host)', () => {
    expect(normalizePreconnectOrigins([
      'https://CDN.example.com/foo',
      'https://cdn.example.com/bar',
      '',
      'ftp://x',
      'not a url',
    ])).toEqual(['https://cdn.example.com']);
  });
});

describe('pickLcpLocalImg', () => {
  it('prefers fetchpriority=high', () => {
    const $ = loadHtml(`<html><body>
      <img src="a.jpg"><img src="b.jpg" fetchpriority="high">
    </body></html>`);
    const landingDir = path.join('L', 'root');
    const fileDir = landingDir;
    const r = pickLcpLocalImg($, { landingDir, fileDir, eagerIdSet: new Set() });
    expect(r?.src).toBe('b.jpg');
  });

  it('uses eager id before first local image', () => {
    const $ = loadHtml(`<html><body>
      <img src="z.jpg"><img id="hero" src="h.jpg">
    </body></html>`);
    const landingDir = path.join('L', 'root');
    const fileDir = landingDir;
    const r = pickLcpLocalImg($, {
      landingDir,
      fileDir,
      eagerIdSet: new Set(['hero']),
    });
    expect(r?.src).toBe('h.jpg');
  });

  it('skips invisible / denylisted hero candidates', () => {
    const $ = loadHtml(`<html><body>
      <img style="display:none" src="bad.webp" width="1" height="1">
      <img src="delivered-w400.webp">
      <img src="ok.webp">
    </body></html>`);
    const landingDir = path.join('L', 'root');
    const fileDir = landingDir;
    const r = pickLcpLocalImg($, { landingDir, fileDir, eagerIdSet: new Set() });
    expect(r?.src).toBe('ok.webp');
  });
});

describe('imgExcludedFromLcp', () => {
  it('detects hidden styling', () => {
    const $ = loadHtml('<img style="opacity:0" src="x">');
    expect(imgExcludedFromLcp($('img'))).toBe(true);
  });
});

describe('toRootHref', () => {
  it('returns root-relative posix path', () => {
    const land = path.join(os.tmpdir(), 'spyowl-land');
    const img = path.join(land, 'images', 'x.webp');
    expect(toRootHref(land, img)).toBe('/images/x.webp');
  });
});

describe('formatPreloadHref', () => {
  it('uses ./ document-relative paths from each HTML file', () => {
    const land = path.join(os.tmpdir(), 'spyowl-preload');
    const idx = path.join(land, 'index.html');
    const asset = path.join(land, 'images', 'a.webp');
    expect(formatPreloadHref(land, idx, asset)).toBe('./images/a.webp');
  });
});
