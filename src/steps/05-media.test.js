import { describe, it, expect, beforeAll, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  __test__,
  ensureVideoPosters,
  SMALL_IMAGE_MAX_BYTES_DEFAULT,
  resolveSmallImageMaxBytes,
} from './05-media.js';
import { shortHash } from '../utils/url-ext.js';
import { loadHtml } from '../utils/html-parser.js';

const { convertImages, convertVideos, pickVideoSourceForPoster } = __test__;

describe('convertImages', () => {
  let sharpMod;

  beforeAll(async () => {
    sharpMod = (await import('sharp')).default;
  });

  it('uses SMALL_IMAGE_MAX_BYTES_DEFAULT 10240', () => {
    expect(SMALL_IMAGE_MAX_BYTES_DEFAULT).toBe(10240);
    expect(resolveSmallImageMaxBytes({})).toBe(10240);
  });

  it('skips encoding for files smaller than smallImageMaxBytes and lists source rel paths', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-media-small-'));
    const srcPath = path.join(tmp, 'dot.png');
    await sharpMod({
      create: {
        width: 8,
        height: 8,
        channels: 3,
        background: { r: 1, g: 2, b: 3 },
      },
    })
      .png()
      .toFile(srcPath);
    const st = await fs.stat(srcPath);
    expect(st.size).toBeLessThan(10240);

    const { converted, smallRasterRel } = await convertImages({
      landingDir: tmp,
      sharp: sharpMod,
      smallImageMaxBytes: 10240,
      preferAvif: false,
    });
    expect(converted).toEqual([]);
    expect(smallRasterRel).toEqual(['dot.png']);
    await fs.stat(srcPath);
    await expect(fs.stat(path.join(tmp, 'dot.webp'))).rejects.toThrow();

    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('encodes WebP when file size is not below smallImageMaxBytes', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-media-convert-'));
    const srcPath = path.join(tmp, 'big.png');
    await sharpMod({
      create: {
        width: 120,
        height: 120,
        channels: 3,
        background: { r: 80, g: 90, b: 100 },
      },
    })
      .png()
      .toFile(srcPath);

    const { converted, smallRasterRel } = await convertImages({
      landingDir: tmp,
      sharp: sharpMod,
      smallImageMaxBytes: 1,
      preferAvif: false,
    });
    expect(converted.length).toBe(1);
    expect(smallRasterRel).toEqual([]);
    await fs.stat(path.join(tmp, 'big.webp'));

    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('same-stem jpg and png produce distinct webp basenames (collision hash from landing-relative path)', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-media-same-stem-'));
    const imagesDir = path.join(tmp, 'images');
    await fs.mkdir(imagesDir, { recursive: true });
    const jpgPath = path.join(imagesDir, '4.jpg');
    const pngPath = path.join(imagesDir, '4.png');
    const bigRaster = {
      create: {
        width: 80,
        height: 80,
        channels: 3,
        background: { r: 50, g: 60, b: 70 },
      },
    };
    await sharpMod(bigRaster).jpeg().toFile(jpgPath);
    await sharpMod(bigRaster).png().toFile(pngPath);

    const { converted } = await convertImages({
      landingDir: tmp,
      sharp: sharpMod,
      smallImageMaxBytes: 1,
      preferAvif: false,
    });
    expect(converted.length).toBe(2);
    const toJpg = converted.find((c) => c.from.replace(/\\/g, '/').endsWith('images/4.jpg'));
    const toPng = converted.find((c) => c.from.replace(/\\/g, '/').endsWith('images/4.png'));
    expect(toJpg.to.replace(/\\/g, '/')).toMatch(/images\/4\.webp$/);
    const expectedTag = shortHash('images/4.png|0', 4);
    expect(toPng.to.replace(/\\/g, '/')).toBe(`images/4-${expectedTag}.webp`);

    await fs.rm(tmp, { recursive: true, force: true });
  });
});

describe('pickVideoSourceForPoster', () => {
  it('uses nested <source src> when video src is absent', () => {
    const $ = loadHtml(
      '<!DOCTYPE html><html><body><video><source src="video/clip.webm" type="video/webm"/></video></body></html>',
    );
    const $video = $('video').first();
    expect(pickVideoSourceForPoster($, $video)).toBe('video/clip.webm');
  });
});

describe('convertVideos', () => {
  it('maps old video to new webm and removes source after successful conversion', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-media-video-convert-'));
    const videoDir = path.join(tmp, 'video');
    await fs.mkdir(videoDir, { recursive: true });
    const srcPath = path.join(videoDir, 'clip.mp4');
    const targetPath = path.join(videoDir, 'clip.webm');
    await fs.writeFile(srcPath, 'original-mp4-bytes', 'utf8');

    const runCmdStub = vi.fn(async (_binary, args) => {
      const outFile = args.at(-1);
      await fs.writeFile(outFile, 'converted-webm-bytes', 'utf8');
    });

    const result = await convertVideos({
      landingDir: tmp,
      ffmpegAvailable: true,
      runCmdImpl: runCmdStub,
    });

    expect(runCmdStub).toHaveBeenCalledTimes(1);
    expect(result.errors).toEqual([]);
    expect(result.converted).toHaveLength(1);
    expect(result.converted[0].from.replace(/\\/g, '/')).toBe('video/clip.mp4');
    expect(result.converted[0].to.replace(/\\/g, '/')).toBe('video/clip.webm');
    await expect(fs.stat(srcPath)).rejects.toThrow();
    await expect(fs.stat(targetPath)).resolves.toBeTruthy();

    await fs.rm(tmp, { recursive: true, force: true });
  });
});

describe('ensureVideoPosters', () => {
  it('creates poster file and writes poster attr for <video><source src>', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-media-video-poster-'));
    const videoDir = path.join(tmp, 'video');
    await fs.mkdir(videoDir, { recursive: true });
    const htmlPath = path.join(tmp, 'index.html');
    const sourceVideoPath = path.join(videoDir, 'clip.webm');
    await fs.writeFile(sourceVideoPath, 'video-bytes', 'utf8');
    await fs.writeFile(
      htmlPath,
      '<!DOCTYPE html><html><body><video><source src="./video/clip.webm" type="video/webm"/></video></body></html>',
      'utf8',
    );

    const runCmdStub = vi.fn(async (_binary, args) => {
      const outFile = args.at(-1);
      await fs.writeFile(outFile, 'fake-png-frame', 'utf8');
    });
    const rasterDecodeStub = vi.fn(() => ({
      webp: () => ({
        toBuffer: async () => Buffer.from('poster-webp-bytes'),
      }),
    }));

    const result = await ensureVideoPosters({
      landingDir: tmp,
      ffmpegAvailable: true,
      sharp: {},
      logger: { warn() {} },
      runCmdImpl: runCmdStub,
      rasterDecodeImpl: rasterDecodeStub,
    });

    expect(result.filesTouched).toBe(1);
    expect(runCmdStub).toHaveBeenCalledTimes(1);
    expect(rasterDecodeStub).toHaveBeenCalledTimes(1);

    const html = await fs.readFile(htmlPath, 'utf8');
    const posterMatch = html.match(/poster="([^"]+)"/);
    expect(posterMatch).not.toBeNull();
    const posterRef = posterMatch[1];
    expect(posterRef).toMatch(/^\.\/images\/poster-clip-/);
    const posterAbs = path.resolve(tmp, posterRef.replace(/^\.\//, ''));
    const posterBuf = await fs.readFile(posterAbs);
    expect(posterBuf.equals(Buffer.from('poster-webp-bytes'))).toBe(true);

    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('creates poster from numbered webm when named ref is missing', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-media-numbered-poster-'));
    const htmlPath = path.join(tmp, 'index.html');
    await fs.writeFile(path.join(tmp, '1.webm'), 'video-bytes', 'utf8');
    await fs.writeFile(
      htmlPath,
      [
        '<!DOCTYPE html><html><body>',
        '<video poster="new_poster-main.png">',
        '  <source src="main.mp4" type="video/mp4"/>',
        '</video>',
        '</body></html>',
      ].join(''),
      'utf8',
    );

    const runCmdStub = vi.fn(async (_binary, args) => {
      const outFile = args.at(-1);
      await fs.writeFile(outFile, 'fake-png-frame', 'utf8');
    });
    const rasterDecodeStub = vi.fn(() => ({
      webp: () => ({
        toBuffer: async () => Buffer.from('poster-webp-bytes'),
      }),
    }));

    const result = await ensureVideoPosters({
      landingDir: tmp,
      ffmpegAvailable: true,
      sharp: {},
      logger: { warn() {} },
      oldToNew: new Map([['main.mp4', '1.webm'], ['1.mp4', '1.webm']]),
      runCmdImpl: runCmdStub,
      rasterDecodeImpl: rasterDecodeStub,
    });

    expect(result.filesTouched).toBe(1);
    expect(runCmdStub).toHaveBeenCalledTimes(1);
    const html = await fs.readFile(htmlPath, 'utf8');
    expect(html).toMatch(/poster="\.\/images\/poster-/);

    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('creates poster when original poster file is missing but webm source exists', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-media-poster-repair-'));
    const videoDir = path.join(tmp, 'video');
    await fs.mkdir(videoDir, { recursive: true });
    const htmlPath = path.join(tmp, 'index.html');
    const sourceVideoPath = path.join(videoDir, 'main.webm');
    await fs.writeFile(sourceVideoPath, 'video-bytes', 'utf8');
    await fs.writeFile(
      htmlPath,
      [
        '<!DOCTYPE html><html><body>',
        '<video poster="images/main.jpg">',
        '  <source src="./video/main.webm" type="video/webm"/>',
        '</video>',
        '</body></html>',
      ].join(''),
      'utf8',
    );

    const runCmdStub = vi.fn(async (_binary, args) => {
      const outFile = args.at(-1);
      await fs.writeFile(outFile, 'fake-png-frame', 'utf8');
    });
    const rasterDecodeStub = vi.fn(() => ({
      webp: () => ({
        toBuffer: async () => Buffer.from('poster-webp-bytes'),
      }),
    }));

    const result = await ensureVideoPosters({
      landingDir: tmp,
      ffmpegAvailable: true,
      sharp: {},
      logger: { warn() {} },
      oldToNew: new Map([
        ['images/main.jpg', 'images/main.webp'],
        ['video/main.mp4', 'video/main.webm'],
      ]),
      runCmdImpl: runCmdStub,
      rasterDecodeImpl: rasterDecodeStub,
    });

    expect(result.filesTouched).toBe(1);
    expect(runCmdStub).toHaveBeenCalledTimes(1);

    const html = await fs.readFile(htmlPath, 'utf8');
    const posterMatch = html.match(/poster="([^"]+)"/);
    expect(posterMatch).not.toBeNull();
    expect(posterMatch[1]).toMatch(/^\.\/images\/poster-main-/);

    await fs.rm(tmp, { recursive: true, force: true });
  });
});
