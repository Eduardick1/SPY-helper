import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  __test__,
  extractMhtml,
  isSafeEntryName,
  neutralizeBaseHref,
  rewriteResourceReferences,
} from './mhtml-unpack.js';

const {
  contentLocationToRelativePath,
  decodePartBody,
  decodeQuotedPrintable,
} = __test__;

const MINIMAL_MHTML = [
  'From: <Saved by Blink>',
  'Snapshot-Content-Location: https://example.com/page',
  'Content-Type: multipart/related; boundary="TEST-BOUNDARY"',
  '',
  '--TEST-BOUNDARY',
  'Content-Type: text/html',
  'Content-Transfer-Encoding: quoted-printable',
  'Content-Location: https://example.com/page?x=1',
  '',
  '<!DOCTYPE html><html><head>',
  '<base href=3D"https://example.com/sub/">',
  '<link rel=3D"stylesheet" href=3D"https://example.com/sub/style.css">',
  '</head><body><img src=3D"cid:img001"></body></html>',
  '--TEST-BOUNDARY',
  'Content-Type: text/css',
  'Content-Transfer-Encoding: 7bit',
  'Content-Location: https://example.com/sub/style.css',
  '',
  'body { color: red; }',
  '--TEST-BOUNDARY',
  'Content-Type: image/png',
  'Content-Transfer-Encoding: base64',
  'Content-ID: <img001>',
  'Content-Location: https://example.com/sub/image.png',
  '',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  '--TEST-BOUNDARY--',
  '',
].join('\r\n');

describe('mhtml-unpack helpers', () => {
  it('isSafeEntryName rejects traversal', () => {
    expect(isSafeEntryName('../evil.html')).toBe(false);
    expect(isSafeEntryName('assets/style.css')).toBe(true);
  });

  it('contentLocationToRelativePath maps URLs to safe paths', () => {
    expect(contentLocationToRelativePath('https://example.com/sub/style.css')).toBe('sub/style.css');
    expect(contentLocationToRelativePath('https://example.com/?x=1', { isHtml: true })).toBe('index.html');
  });

  it('contentLocationToRelativePath appends extension for Blink cid: CSS locations', () => {
    expect(
      contentLocationToRelativePath('cid:css-uuid@mhtml.blink', { contentType: 'text/css' }),
    ).toBe('css-uuid@mhtml.blink.css');
  });

  it('decodePartBody handles quoted-printable and base64', () => {
    expect(decodeQuotedPrintable('hello=3Dworld')).toEqual(Buffer.from('hello=world'));
    expect(decodePartBody('aGVsbG8=', 'base64').toString('utf8')).toBe('hello');
  });

  it('neutralizeBaseHref strips remote base', () => {
    const html = '<html><head><base href="https://example.com/sub/"></head></html>';
    expect(neutralizeBaseHref(html)).toContain('<base href="./">');
    expect(neutralizeBaseHref(html)).not.toContain('https://example.com/sub/');
  });

  it('rewriteResourceReferences rewrites cid and absolute URLs', () => {
    const cidMap = new Map([['img001', 'sub/image.png']]);
    const urlMap = new Map([
      ['https://example.com/sub/style.css', 'sub/style.css'],
    ]);
    const html = '<img src="cid:img001"><link href="https://example.com/sub/style.css">';
    const out = rewriteResourceReferences(html, { cidMap, urlMap });
    expect(out).toContain('src="sub/image.png"');
    expect(out).toContain('href="sub/style.css"');
  });
});

describe('extractMhtml', () => {
  it('extracts html, css, and cid-linked image from minimal fixture', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-mhtml-'));
    try {
      const mhtmlPath = path.join(tmp, 'sample.mhtml');
      const destDir = path.join(tmp, 'out');
      await fs.writeFile(mhtmlPath, MINIMAL_MHTML, 'latin1');

      const res = await extractMhtml(mhtmlPath, destDir);
      expect(res.entryCount).toBe(3);
      expect(res.indexPath).toBe(path.join(destDir, 'index.html'));

      const html = await fs.readFile(path.join(destDir, 'index.html'), 'utf8');
      expect(html).toContain('<base href="./">');
      expect(html).toContain('sub/style.css');
      expect(html).toContain('sub/image.png');

      const css = await fs.readFile(path.join(destDir, 'sub/style.css'), 'utf8');
      expect(css).toContain('color: red');

      const png = await fs.readFile(path.join(destDir, 'sub/image.png'));
      expect(png.length).toBeGreaterThan(0);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('extracts Blink-style cid: CSS parts with .css extension and rewrites link', async () => {
    const blinkCssMhtml = [
      'From: <Saved by Blink>',
      'Snapshot-Content-Location: https://example.com/page',
      'Content-Type: multipart/related; boundary="BLINK-BOUNDARY"',
      '',
      '--BLINK-BOUNDARY',
      'Content-Type: text/html',
      'Content-Transfer-Encoding: 7bit',
      'Content-Location: https://example.com/page',
      '',
      '<!DOCTYPE html><html><head>',
      '<link rel="stylesheet" href="cid:css-test-uuid@mhtml.blink">',
      '</head><body>ok</body></html>',
      '--BLINK-BOUNDARY',
      'Content-Type: text/css',
      'Content-Transfer-Encoding: 7bit',
      'Content-Location: cid:css-test-uuid@mhtml.blink',
      '',
      'body { background: #fff; }',
      '--BLINK-BOUNDARY--',
      '',
    ].join('\r\n');

    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-mhtml-blink-'));
    try {
      const mhtmlPath = path.join(tmp, 'blink.mhtml');
      const destDir = path.join(tmp, 'out');
      await fs.writeFile(mhtmlPath, blinkCssMhtml, 'latin1');

      const res = await extractMhtml(mhtmlPath, destDir);
      expect(res.entryCount).toBe(2);

      const cssPath = path.join(destDir, 'css-test-uuid@mhtml.blink.css');
      await expect(fs.access(cssPath)).resolves.toBeUndefined();
      const css = await fs.readFile(cssPath, 'utf8');
      expect(css).toContain('background: #fff');

      const html = await fs.readFile(path.join(destDir, 'index.html'), 'utf8');
      expect(html).toContain('href="css-test-uuid@mhtml.blink.css"');
      expect(html).not.toContain('cid:css-test-uuid@mhtml.blink');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('skips unsafe Content-Location paths', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-mhtml-unsafe-'));
    try {
      const unsafeMhtml = [
        'Content-Type: multipart/related; boundary="B"',
        '',
        '--B',
        'Content-Type: text/html',
        'Content-Transfer-Encoding: 7bit',
        '',
        '<html><body>ok</body></html>',
        '--B',
        'Content-Type: text/plain',
        'Content-Transfer-Encoding: 7bit',
        'Content-Location: ../../etc/passwd',
        '',
        'nope',
        '--B--',
        '',
      ].join('\r\n');
      const mhtmlPath = path.join(tmp, 'unsafe.mhtml');
      const destDir = path.join(tmp, 'out');
      await fs.writeFile(mhtmlPath, unsafeMhtml, 'latin1');

      const res = await extractMhtml(mhtmlPath, destDir);
      expect(res.entryCount).toBe(1);
      await expect(fs.access(path.join(destDir, 'etc/passwd'))).rejects.toThrow();
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
