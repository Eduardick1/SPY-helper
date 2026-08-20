import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  formatImgHrefLikeOriginal,
  findPictureToUnwrap,
  findUnmarkedPictureToReplace,
  ResponsiveSrcsetStep,
  normalizeSmallRasterRelSet,
  buildResponsiveSmallSkipSet,
  resolveRasterAbsForImg,
  applyIntrinsicDimensionsFromRaster,
  landingRelCandidatesForImgSrc,
} from './051-responsive-srcset.js';
import { loadHtml } from '../utils/html-parser.js';
import { shortHash } from '../utils/url-ext.js';

/** Windows can briefly lock files after Sharp reads; retry temp cleanup. */
async function rmTmpDir(dir, attempts = 8) {
  for (let i = 0; i < attempts; i++) {
    try {
      await fs.rm(dir, { recursive: true, force: true });
      return;
    } catch (e) {
      const code = /** @type {NodeJS.ErrnoException} */ (e).code;
      if (code !== 'EBUSY' && code !== 'EPERM') throw e;
      await new Promise((r) => setTimeout(r, 80 * (i + 1)));
    }
  }
}

describe('formatImgHrefLikeOriginal', () => {
  it('preserves root-relative and ./ styles', () => {
    const land = path.join(os.tmpdir(), 'spyowl-land');
    const img = path.join(land, 'images', 'x.webp');
    expect(formatImgHrefLikeOriginal('/images/x.webp', land, land, img)).toBe('/images/x.webp');

    const idx = path.join(land, 'index.html');
    const pic = path.join(land, 'pic.webp');
    expect(formatImgHrefLikeOriginal('./pic.webp', land, path.dirname(idx), pic)).toBe('./pic.webp');
  });
});

describe('normalizeSmallRasterRelSet', () => {
  it('normalizes Windows-style segments to posix keys', () => {
    const s = normalizeSmallRasterRelSet(['images\\chip.webp', 'x.avif']);
    expect(s.has('images/chip.webp')).toBe(true);
    expect(s.has('x.avif')).toBe(true);
  });

  it('adds webp/avif basename aliases for png/jpg sources', () => {
    const s = normalizeSmallRasterRelSet(['images/a.png']);
    expect(s.has('images/a.png')).toBe(true);
    expect(s.has('images/a.webp')).toBe(true);
    expect(s.has('images/a.avif')).toBe(true);
  });
});

describe('buildResponsiveSmallSkipSet', () => {
  it('drops stem.webp alias when that path is a real conversion output (tiny jpg + full png)', () => {
    const small = ['images/4.jpg'];
    const media = [{ from: 'images/4.png', to: 'images/4.webp' }];
    const s = buildResponsiveSmallSkipSet(small, media);
    expect(s.has('images/4.jpg')).toBe(true);
    expect(s.has('images/4.webp')).toBe(false);
    expect(s.has('images/4.avif')).toBe(true);
  });
});

describe('resolveRasterAbsForImg', () => {
  let sharpMod;

  beforeAll(async () => {
    sharpMod = (await import('sharp')).default;
  });

  it('maps legacy .png to proven .webp via media.images (no blind stem.webp bind)', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-resolve-'));
    const imagesDir = path.join(tmp, 'images');
    await fs.mkdir(imagesDir, { recursive: true });
    const out = path.join(imagesDir, 'pic.webp');
    await sharpMod({
      create: {
        width: 20,
        height: 2,
        channels: 3,
        background: { r: 10, g: 20, b: 30 },
      },
    })
      .webp()
      .toFile(out);

    const idx = path.join(tmp, 'index.html');
    const mediaImages = [{ from: 'images/pic.png', to: 'images/pic.webp' }];
    const resolved = await resolveRasterAbsForImg(tmp, path.dirname(idx), 'images/pic.png', null, {
      mediaImages,
    });
    expect(resolved).not.toBeNull();
    expect(resolved.abs.replace(/\\/g, '/')).toMatch(/images\/pic\.webp$/);
    expect(resolved.ext).toBe('.webp');

    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('same-stem legacy jpg vs png: each ref resolves to its own webp, not the other', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-same-stem-'));
    const imagesDir = path.join(tmp, 'images');
    await fs.mkdir(imagesDir, { recursive: true });
    const tagPng = shortHash('images/4.png|0', 4);
    const webpJpg = path.join(imagesDir, '4.webp');
    const webpPng = path.join(imagesDir, `4-${tagPng}.webp`);
    const mk = (out) =>
      sharpMod({
        create: {
          width: 40,
          height: 4,
          channels: 3,
          background: { r: 1, g: 2, b: 3 },
        },
      })
        .webp()
        .toFile(out);
    await mk(webpJpg);
    await mk(webpPng);

    const idx = path.join(tmp, 'index.html');
    const mediaImages = [
      { from: 'images/4.jpg', to: 'images/4.webp' },
      { from: 'images/4.png', to: `images/4-${tagPng}.webp` },
    ];

    const rJpg = await resolveRasterAbsForImg(tmp, path.dirname(idx), 'images/4.jpg', null, { mediaImages });
    const rPng = await resolveRasterAbsForImg(tmp, path.dirname(idx), 'images/4.png', null, { mediaImages });
    expect(rJpg.abs.replace(/\\/g, '/')).toMatch(/images\/4\.webp$/);
    expect(rPng.abs.replace(/\\/g, '/')).toMatch(new RegExp(`images/4-${tagPng}\\.webp$`));

    const wrong = await resolveRasterAbsForImg(tmp, path.dirname(idx), 'images/4.png', null, {
      mediaImages: [{ from: 'images/4.jpg', to: 'images/4.webp' }],
    });
    expect(wrong).toBeNull();

    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('resolves .png on disk when listed in smallRasterRel (skipped conversion)', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-resolve-png-'));
    const imagesDir = path.join(tmp, 'images');
    await fs.mkdir(imagesDir, { recursive: true });
    const out = path.join(imagesDir, 'pic.png');
    await sharpMod({
      create: {
        width: 20,
        height: 2,
        channels: 3,
        background: { r: 10, g: 20, b: 30 },
      },
    })
      .png()
      .toFile(out);

    const idx = path.join(tmp, 'index.html');
    const smallSet = normalizeSmallRasterRelSet(['images/pic.png']);
    const resolved = await resolveRasterAbsForImg(tmp, path.dirname(idx), 'images/pic.png', smallSet);
    expect(resolved).not.toBeNull();
    expect(resolved.abs.replace(/\\/g, '/')).toMatch(/images\/pic\.png$/);
    expect(resolved.ext).toBe('.png');

    await fs.rm(tmp, { recursive: true, force: true });
  });
});

describe('landingRelCandidatesForImgSrc', () => {
  it('keeps absolute refs root-anchored only', () => {
    const cands = landingRelCandidatesForImgSrc('/foo.png', 'sub');
    expect(cands).toContain('/foo.png');
    expect(cands).toContain('foo.png');
    expect(cands).not.toContain('sub/foo.png');
  });

  it('includes decoded and flattened candidates for encoded refs', () => {
    const encoded = '%2E%2E%2Fupload%2Fuploads%2F6976517f6499f%2Emp4';
    const cands = landingRelCandidatesForImgSrc(encoded, 'index');
    expect(cands).toContain('../upload/uploads/6976517f6499f.mp4');
    expect(cands).toContain('.._upload_uploads_6976517f6499f.mp4');
  });
});

describe('applyIntrinsicDimensionsFromRaster', () => {
  it('preserves existing width/height attributes', async () => {
    const $ = loadHtml('<img src="tile.webp" width="999" height="1"/>');
    const img = $('img');
    await applyIntrinsicDimensionsFromRaster(
      img,
      path.join(os.tmpdir(), `nonexistent-spyowl-${Date.now()}.webp`),
    );
    expect(img.attr('width')).toBe('999');
    expect(img.attr('height')).toBe('1');
  });
});

describe('findPictureToUnwrap', () => {
  it('returns picture when img is its sole child', () => {
    const $ = loadHtml(
      '<picture><source srcset="a.jpg"/><img src="x.webp"/></picture>',
    );
    const img = $('img')[0];
    const pic = findPictureToUnwrap($, img);
    expect(pic).toBeTruthy();
    expect(pic.is('picture')).toBe(true);
    expect(pic.find('img')).toHaveLength(1);
  });

  it('returns null when picture contains multiple imgs', () => {
    const $ = loadHtml(
      '<picture><img src="a.webp"/><img src="b.webp"/></picture>',
    );
    expect(findPictureToUnwrap($, $('img')[0])).toBeNull();
  });

  it('returns marked legacy picture for unwrap', () => {
    const $ = loadHtml(
      '<picture data-spyowl-responsive="1"><source srcset="x-w400.webp"/><img src="x-w1200.webp"/></picture>',
    );
    const pic = findPictureToUnwrap($, $('img')[0]);
    expect(pic).toBeTruthy();
    expect(pic.is('picture')).toBe(true);
  });
});

describe('findUnmarkedPictureToReplace', () => {
  it('returns null for img already in marked picture', () => {
    const $ = loadHtml(
      '<picture data-spyowl-responsive="1"><img src="x.webp"/></picture>',
    );
    expect(findUnmarkedPictureToReplace($, $('img')[0])).toBeNull();
  });
});

describe('ResponsiveSrcsetStep unwrap-only', () => {
  let sharpMod;

  beforeAll(async () => {
    sharpMod = (await import('sharp')).default;
  });

  async function writeWebpRaster(dir, basename, widthPx) {
    const out = path.join(dir, basename);
    await sharpMod({
      create: {
        width: widthPx,
        height: 2,
        channels: 3,
        background: { r: 90, g: 120, b: 140 },
      },
    })
      .webp()
      .toFile(out);
  }

  async function writePngRaster(dir, basename, widthPx) {
    const out = path.join(dir, basename);
    await sharpMod({
      create: {
        width: widthPx,
        height: 2,
        channels: 3,
        background: { r: 90, g: 120, b: 140 },
      },
    })
      .png()
      .toFile(out);
  }

  it('unwraps legacy picture to plain img with single webp src', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-unwrap-'));
    await writeWebpRaster(tmp, 'hero.webp', 600);

    const htmlPath = path.join(tmp, 'index.html');
    await fs.writeFile(
      htmlPath,
      '<!DOCTYPE html><html><body>' +
        '<picture><source srcset="legacy.jpg" type="image/jpeg"/>' +
        '<img src="hero.webp" alt="h"/></picture>' +
        '</body></html>',
      'utf8',
    );

    const step = new ResponsiveSrcsetStep();
    await step.rewriteHtmlImages({ landingDir: tmp });

    const out = await fs.readFile(htmlPath, 'utf8');
    const $ = loadHtml(out);
    expect($('picture')).toHaveLength(0);
    expect($('source')).toHaveLength(0);
    expect($('img')).toHaveLength(1);
    expect($('img').attr('src')).toMatch(/hero\.webp$/);
    expect($('img').attr('loading')).toBeUndefined();

    await rmTmpDir(tmp);
  });

  it('preserves width/height and does not set loading', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-unwrap-dims-'));
    await writeWebpRaster(tmp, 'wide.webp', 800);

    const htmlPath = path.join(tmp, 'index.html');
    await fs.writeFile(
      htmlPath,
      '<!DOCTYPE html><html><body>' +
        '<img width="800" height="90" src="wide.webp" alt="w"/>' +
        '</body></html>',
      'utf8',
    );

    const step = new ResponsiveSrcsetStep();
    await step.rewriteHtmlImages({ landingDir: tmp });

    const $ = loadHtml(await fs.readFile(htmlPath, 'utf8'));
    expect($('img').attr('src')).toMatch(/wide\.webp$/);
    expect($('img').attr('width')).toBe('800');
    expect($('img').attr('height')).toBe('90');
    expect($('img').attr('loading')).toBeUndefined();

    await rmTmpDir(tmp);
  });

  it('second run is idempotent', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-unwrap-idem-'));
    await writeWebpRaster(tmp, 'hero.webp', 600);

    const htmlPath = path.join(tmp, 'index.html');
    await fs.writeFile(
      htmlPath,
      '<!DOCTYPE html><html><body><picture><img src="hero.webp" alt="h"/></picture></body></html>',
      'utf8',
    );

    const step = new ResponsiveSrcsetStep();
    const opts = { landingDir: tmp };
    await step.rewriteHtmlImages(opts);
    const once = await fs.readFile(htmlPath, 'utf8');
    await step.rewriteHtmlImages(opts);
    const twice = await fs.readFile(htmlPath, 'utf8');
    expect(twice).toBe(once);
    expect(loadHtml(twice)('picture')).toHaveLength(0);

    await rmTmpDir(tmp);
  });

  it('unwraps legacy marked picture from old pipeline', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-unwrap-marked-'));
    await writeWebpRaster(tmp, 'hero.webp', 600);

    const htmlPath = path.join(tmp, 'index.html');
    await fs.writeFile(
      htmlPath,
      '<!DOCTYPE html><html><body>' +
        '<picture data-spyowl-responsive="1">' +
        '<source media="(max-width: 480px)" srcset="hero-w400.webp" type="image/webp"/>' +
        '<img src="hero.webp" alt="h"/></picture></body></html>',
      'utf8',
    );

    const step = new ResponsiveSrcsetStep();
    await step.rewriteHtmlImages({ landingDir: tmp });

    const $ = loadHtml(await fs.readFile(htmlPath, 'utf8'));
    expect($('picture')).toHaveLength(0);
    expect($('source')).toHaveLength(0);
    expect($('img').attr('src')).toMatch(/hero\.webp$/);
    expect($('img').attr('data-spyowl-responsive')).toBeUndefined();

    await rmTmpDir(tmp);
  });

  it('small raster: unwrap picture, keep png src, no loading attr', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-unwrap-small-'));
    await writePngRaster(tmp, 'tiny.png', 80);

    const htmlPath = path.join(tmp, 'index.html');
    await fs.writeFile(
      htmlPath,
      '<!DOCTYPE html><html><body>' +
        '<picture><img src="tiny.png" decoding="async" alt="t"/></picture>' +
        '</body></html>',
      'utf8',
    );

    const step = new ResponsiveSrcsetStep();
    await step.rewriteHtmlImages({
      landingDir: tmp,
      smallRasterRel: ['tiny.png'],
    });

    const $ = loadHtml(await fs.readFile(htmlPath, 'utf8'));
    expect($('picture')).toHaveLength(0);
    expect($('source')).toHaveLength(0);
    expect($('img').attr('src')).toMatch(/tiny\.png$/);
    expect($('img').attr('loading')).toBeUndefined();
    expect($('img').attr('decoding')).toBe('async');

    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('is enabled when skipMedia is false regardless of responsiveSrcset config', async () => {
    const step = new ResponsiveSrcsetStep();
    expect(await step.isEnabled({
      flags: { skipMedia: false },
      config: { media: { responsiveSrcset: false } },
    })).toBe(true);
    expect(await step.isEnabled({
      flags: { skipMedia: true },
      config: { media: { responsiveSrcset: true } },
    })).toBe(false);
  });
});
