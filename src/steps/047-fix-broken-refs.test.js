import { describe, it, expect } from 'vitest';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import { __test__, FixBrokenRefsStep } from './047-fix-broken-refs.js';
import { rewriteLandingReferences } from './035-normalize.js';

const { findReplacement } = __test__;

/** Mirror buildAssetIndex lists without touching disk. */
function makeIndex(files) {
  const byLowerBasename = new Map();
  const byLowerStem = new Map();
  for (const rel of files) {
    const base = path.posix.basename(rel);
    const key = base.toLowerCase();
    if (!byLowerBasename.has(key)) byLowerBasename.set(key, []);
    byLowerBasename.get(key).push(rel);
    const stem = base.replace(/\.[^.]+$/, '').toLowerCase();
    if (stem) {
      if (!byLowerStem.has(stem)) byLowerStem.set(stem, []);
      byLowerStem.get(stem).push(rel);
    }
  }
  return { byLowerBasename, byLowerStem };
}

describe('findReplacement', () => {
  it('does not rewrite 4.png to 4.jpg when only jpg exists elsewhere', () => {
    const index = makeIndex(['images/4.jpg']);
    expect(findReplacement('4.png', index)).toBeNull();
  });

  it('picks 4.webp when png is missing after conversion', () => {
    const index = makeIndex(['index/4.webp']);
    expect(findReplacement('4.png', index)).toBe('index/4.webp');
  });

  it('prefers webp over unrelated jpg when both exist', () => {
    const index = makeIndex(['images/4.jpg', 'foo/4.webp']);
    expect(findReplacement('4.png', index)).toBe('foo/4.webp');
  });

  it('returns null when multiple webp candidates share the stem (ambiguous)', () => {
    const index = makeIndex(['a/4.webp', 'b/4.webp']);
    expect(findReplacement('4.png', index)).toBeNull();
  });

  it('returns the sole matching png when basename is unique', () => {
    const index = makeIndex(['assets/icon.png']);
    expect(findReplacement('icon.PNG', index)).toBe('assets/icon.png');
  });

  it('returns null when two png files share the same basename', () => {
    const index = makeIndex(['x/4.png', 'y/4.png']);
    expect(findReplacement('4.png', index)).toBeNull();
  });
});

describe('rewriteLandingReferences (media-safe)', () => {
  it('does not rewrite ./index/4.png using another folder mapping entry', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-media-rewrite-'));
    try {
      await fs.mkdir(path.join(tmp, 'index'), { recursive: true });
      await fs.writeFile(path.join(tmp, 'index.html'), '<img src="./index/4.png">', 'utf8');
      const mapping = new Map([['images/4.png', 'images/4.webp']]);
      await rewriteLandingReferences(tmp, mapping, { allowBasenameFallback: false });
      const out = await fs.readFile(path.join(tmp, 'index.html'), 'utf8');
      expect(out).toContain('./index/4.png');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('rewrites when mapping oldRel matches directory-qualified ref', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-media-rewrite2-'));
    try {
      await fs.mkdir(path.join(tmp, 'index'), { recursive: true });
      await fs.writeFile(path.join(tmp, 'index.html'), '<img src="./index/4.png">', 'utf8');
      const mapping = new Map([['index/4.png', 'images/4.webp']]);
      await rewriteLandingReferences(tmp, mapping, { allowBasenameFallback: false });
      const out = await fs.readFile(path.join(tmp, 'index.html'), 'utf8');
      expect(out).toMatch(/images\/4\.webp/);
      expect(out).not.toContain('index/4.png');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});

describe('FixBrokenRefsStep encoded refs', () => {
  it('keeps encoded traversal media refs for later canonical rewrite', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-047-encoded-'));
    try {
      const htmlPath = path.join(tmp, 'index.html');
      const encodedVideo = '%2E%2E%2Fupload%2Fuploads%2F6976517f6499f%2Emp4';
      const encodedImage = '%2E%2E%2Fupload%2Fuploads%2F6976517f6499f%2Ewebp';
      await fs.mkdir(path.join(tmp, 'video'), { recursive: true });
      await fs.mkdir(path.join(tmp, 'images'), { recursive: true });
      await fs.writeFile(path.join(tmp, 'video', '.._upload_uploads_6976517f6499f.mp4'), 'bytes', 'utf8');
      await fs.writeFile(path.join(tmp, 'video', '.._upload_uploads_6976517f6499f.webm'), 'bytes', 'utf8');
      await fs.writeFile(path.join(tmp, 'images', '.._upload_uploads_6976517f6499f.webp'), 'bytes', 'utf8');
      await fs.writeFile(
        htmlPath,
        [
          '<!DOCTYPE html><html><body>',
          `<video><source src="${encodedVideo}" type="video/mp4"></video>`,
          `<img src="${encodedImage}" alt="preview">`,
          '</body></html>',
        ].join(''),
        'utf8',
      );

      const step = new FixBrokenRefsStep();
      const ctx = {
        paths: { landingDir: tmp },
        flags: { dryRun: false },
        logger: { info() {}, warn() {}, error() {}, debug() {} },
        stats: {},
        addWarning() {},
      };
      await step.run(ctx);
      const out = await fs.readFile(htmlPath, 'utf8');
      expect(out).toContain('<source');
      expect(out).toContain('video/.._upload_uploads_6976517f6499f.mp4');
      expect(out).toContain('images/.._upload_uploads_6976517f6499f.webp');
      expect(out).not.toContain('data-broken-src');
      expect(out).not.toContain('data-broken-ref');
      expect(out).not.toContain('<video></video>');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('does not drop unresolved encoded traversal media refs', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-047-encoded-unresolved-'));
    try {
      const htmlPath = path.join(tmp, 'index.html');
      const encodedVideo = '%2E%2E%2Fupload%2Fuploads%2F6976517f6499f%2Emp4';
      const encodedImage = '%2E%2E%2Fupload%2Fuploads%2F6976517f6499f%2Ewebp';
      await fs.writeFile(
        htmlPath,
        [
          '<!DOCTYPE html><html><body>',
          `<video><source src="${encodedVideo}" type="video/mp4"></video>`,
          `<img src="${encodedImage}" alt="preview">`,
          '</body></html>',
        ].join(''),
        'utf8',
      );

      const step = new FixBrokenRefsStep();
      const ctx = {
        paths: { landingDir: tmp },
        flags: { dryRun: false },
        logger: { info() {}, warn() {}, error() {}, debug() {} },
        stats: {},
        addWarning() {},
      };
      await step.run(ctx);
      const out = await fs.readFile(htmlPath, 'utf8');
      expect(out).toContain(`source src="${encodedVideo}"`);
      expect(out).toContain(`img src="${encodedImage}"`);
      expect(out).not.toContain('data-broken-src');
      expect(out).not.toContain('data-broken-ref');
      expect(out).not.toContain('<video></video>');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('keeps unresolved main.mp4 source and poster for step 052', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-047-video-defer-'));
    try {
      const htmlPath = path.join(tmp, 'index.html');
      await fs.writeFile(
        htmlPath,
        [
          '<!DOCTYPE html><html><body>',
          '<video poster="images/main.jpg">',
          '  <source src="video/main.mp4" type="video/mp4"/>',
          '</video>',
          '</body></html>',
        ].join(''),
        'utf8',
      );

      const step = new FixBrokenRefsStep();
      await step.run({
        paths: { landingDir: tmp },
        flags: { dryRun: false },
        logger: { info() {}, warn() {}, error() {}, debug() {} },
        stats: {},
        addWarning() {},
      });

      const out = await fs.readFile(htmlPath, 'utf8');
      expect(out).toContain('source src="video/main.mp4"');
      expect(out).toContain('poster="images/main.jpg"');
      expect(out).not.toContain('data-broken-ref');
      expect(out).not.toContain('<video></video>');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('strips bogus srcset on <source> but keeps src attribute', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-047-srcset-source-'));
    try {
      const htmlPath = path.join(tmp, 'index.html');
      await fs.writeFile(
        htmlPath,
        [
          '<!DOCTYPE html><html><body>',
          '<video poster="bill.jpg">',
          '  <source src="bill.mp4" type="video/mp4" srcset="./images/">',
          '</video>',
          '</body></html>',
        ].join(''),
        'utf8',
      );

      const step = new FixBrokenRefsStep();
      await step.run({
        paths: { landingDir: tmp },
        flags: { dryRun: false },
        logger: { info() {}, warn() {}, error() {}, debug() {} },
        stats: {},
        addWarning() {},
      });

      const out = await fs.readFile(htmlPath, 'utf8');
      expect(out).toContain('source src="bill.mp4"');
      expect(out).not.toContain('srcset=');
      expect(out).not.toMatch(/<video[^>]*>\s*<\/video>/);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('does not drop unresolved traversal media <source> refs in decoded form', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-047-traversal-source-'));
    try {
      const htmlPath = path.join(tmp, 'index.html');
      const traversalVideo = '../upload/uploads/6976517f6499f.mp4';
      await fs.writeFile(
        htmlPath,
        [
          '<!DOCTYPE html><html><body>',
          `<video><source src="${traversalVideo}" type="video/mp4"></video>`,
          '</body></html>',
        ].join(''),
        'utf8',
      );

      const step = new FixBrokenRefsStep();
      const ctx = {
        paths: { landingDir: tmp },
        flags: { dryRun: false },
        logger: { info() {}, warn() {}, error() {}, debug() {} },
        stats: {},
        addWarning() {},
      };
      await step.run(ctx);
      const out = await fs.readFile(htmlPath, 'utf8');
      expect(out).toContain(`source src="${traversalVideo}"`);
      expect(out).not.toContain('<video></video>');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
