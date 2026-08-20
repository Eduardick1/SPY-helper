import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  __test__,
  UpdateImageReferencesStep,
} from './052-update-image-references.js';
import { FixBrokenRefsStep } from './047-fix-broken-refs.js';
import { PruneStep } from './065-prune.js';

const {
  buildImageMappingPayload,
  stripQueryHash,
  landingRelCandidatesForRef,
  rewriteRefToNew,
  rewriteSrcsetValue,
  patchJsFile,
} = __test__;

describe('stripQueryHash', () => {
  it('strips query and hash', () => {
    expect(stripQueryHash('a/b.png?v=1')).toBe('a/b.png');
    expect(stripQueryHash('a/b.png#frag')).toBe('a/b.png');
  });
});

describe('landingRelCandidatesForRef', () => {
  it('normalizes relative candidates', () => {
    const c = landingRelCandidatesForRef('images/x.jpg', 'css');
    expect(c.some((x) => x === 'images/x.jpg')).toBe(true);
    expect(c.some((x) => x === 'css/images/x.jpg')).toBe(true);
  });

  it('does not generate flattened alias for normal refs', () => {
    const c = landingRelCandidatesForRef('images/x.jpg', 'css');
    expect(c).not.toContain('images_x.jpg');
  });

  it('includes decoded and flattened alias candidates for encoded refs', () => {
    const c = landingRelCandidatesForRef('%2E%2E%2Fupload%2Fuploads%2F6976517f6499f%2Emp4', 'index');
    expect(c).toContain('../upload/uploads/6976517f6499f.mp4');
    expect(c).toContain('.._upload_uploads_6976517f6499f.mp4');
    expect(c).toContain('video/.._upload_uploads_6976517f6499f.mp4');
  });

  it('keeps absolute refs root-anchored only', () => {
    const c = landingRelCandidatesForRef('/foo.png', 'sub');
    expect(c).toContain('/foo.png');
    expect(c).toContain('foo.png');
    expect(c).not.toContain('sub/foo.png');
  });
});

describe('rewriteRefToNew', () => {
  it('preserves query string', () => {
    const out = rewriteRefToNew('images/a.jpg', 'images/a-w1200.webp', 'css', '../images/a.jpg?v=1');
    expect(out.endsWith('?v=1')).toBe(true);
    expect(out).toContain('..');
  });
});

describe('rewriteSrcsetValue', () => {
  it('rewrites comma-separated descriptors', () => {
    const map = new Map([['img/h.jpg', 'img/h-w800.webp']]);
    const out = rewriteSrcsetValue('img/h.jpg 800w, img/h.jpg 1200w', '.', map);
    expect(out).toContain('img/h-w800.webp');
    expect(out).not.toContain('img/h.jpg');
  });
});

describe('patchJsFile', () => {
  it('replaces quoted literals only', () => {
    const pairs = [['img/a.jpg', 'img/a-w1200.webp']];
    const { code } = patchJsFile('const u = "img/a.jpg";', pairs);
    expect(code).toContain('"img/a-w1200.webp"');
  });
});

describe('buildImageMappingPayload', () => {
  it('maps single media.to path without width variants', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-052-map-'));
    const land = path.join(tmp, 'land');
    await fs.mkdir(path.join(land, 'img'), { recursive: true });
    const sharpMod = (await import('sharp')).default;
    await sharpMod({
      create: { width: 120, height: 10, channels: 3, background: { r: 1, g: 2, b: 3 } },
    })
      .webp()
      .toFile(path.join(land, 'img', '4.webp'));

    const ctx = {
      paths: { landingDir: land },
      config: { media: { responsiveSrcset: false } },
      stats: {
        media: {
          images: [{ from: 'img/4.jpg', to: 'img/4.webp' }],
          imageUsedInByOldPath: { 'img/4.jpg': ['index.html'] },
          rasterNameConflicts: 0,
        },
        imageMappingNameConflicts: 0,
      },
    };
    const p = await buildImageMappingPayload(ctx);
    expect(p.mappings).toHaveLength(1);
    expect(p.mappings[0].newPath).toBe('img/4.webp');
    expect(p.mappings[0].width).toBe(120);
    expect(p.totalProcessed).toBe(1);

    await fs.rm(tmp, { recursive: true, force: true });
  });
});

describe('UpdateImageReferencesStep', () => {
  it('is enabled when only video mappings exist', async () => {
    const step = new UpdateImageReferencesStep();
    const enabled = await step.isEnabled({
      flags: { skipMedia: false },
      stats: { media: { images: [], videos: [{ from: 'video/a.mp4', to: 'video/a.webm' }] } },
    });
    expect(enabled).toBe(true);
  });

  it('writes mapping and patches html', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-052-'));
    const landing = path.join(tmp, 'land');
    await fs.mkdir(landing, { recursive: true });
    await fs.writeFile(
      path.join(landing, 'index.html'),
      '<!DOCTYPE html><html><body><img src="img/x.jpg" alt="x"/></body></html>',
      'utf8',
    );

    const ctx = {
      paths: {
        landingDir: landing,
        outputDir: tmp,
        projectName: 'proj',
      },
      flags: { dryRun: false, skipMedia: false },
      logger: { info() {}, warn() {}, error() {}, debug() {}, chalk: { green: (s) => s } },
      stats: {
        media: {
          images: [{ from: 'img/x.jpg', to: 'img/x.webp' }],
          imageUsedInByOldPath: { 'img/x.jpg': ['index.html'] },
          rasterNameConflicts: 0,
        },
        responsiveSrcset: {},
        imageMappingNameConflicts: 0,
      },
      config: { media: { responsiveSrcset: false } },
      warnings: [],
      errors: [],
      addWarning() {},
      addError() {},
    };

    const step = new UpdateImageReferencesStep();
    await step.run(ctx);

    const mapPath = path.join(tmp, 'image-mapping.json');
    const raw = await fs.readFile(mapPath, 'utf8');
    const doc = JSON.parse(raw);
    expect(doc.mappings[0].oldPath).toBe('img/x.jpg');
    expect(doc.mappings[0].newPath).toBe('img/x.webp');

    const html = await fs.readFile(path.join(landing, 'index.html'), 'utf8');
    expect(html).toContain('img/x.webp');
    expect(html).not.toContain('img/x.jpg');

    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('rewrites video source/src/poster refs and includes video mappings', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-052-video-'));
    const landing = path.join(tmp, 'land');
    await fs.mkdir(path.join(landing, 'video'), { recursive: true });
    await fs.mkdir(path.join(landing, 'images'), { recursive: true });
    await fs.writeFile(
      path.join(landing, 'index.html'),
      [
        '<!DOCTYPE html><html><body>',
        '<video poster="images/poster-old.jpg">',
        '  <source src="video/clip.mp4" type="video/mp4"/>',
        '</video>',
        '</body></html>',
      ].join(''),
      'utf8',
    );

    const ctx = {
      paths: {
        landingDir: landing,
        outputDir: tmp,
        projectName: 'proj',
      },
      flags: { dryRun: false, skipMedia: false },
      logger: { info() {}, warn() {}, error() {}, debug() {}, chalk: { green: (s) => s } },
      stats: {
        media: {
          images: [{ from: 'images/poster-old.jpg', to: 'images/poster-old.webp' }],
          videos: [{ from: 'video/clip.mp4', to: 'video/clip.webm' }],
          imageUsedInByOldPath: { 'images/poster-old.jpg': ['index.html'] },
          rasterNameConflicts: 0,
        },
        responsiveSrcset: {},
        imageMappingNameConflicts: 0,
      },
      config: { media: { responsiveSrcset: false } },
      warnings: [],
      errors: [],
      addWarning() {},
      addError() {},
    };

    const step = new UpdateImageReferencesStep();
    expect(await step.isEnabled(ctx)).toBe(true);
    await step.run(ctx);

    const mapPath = path.join(tmp, 'image-mapping.json');
    const raw = await fs.readFile(mapPath, 'utf8');
    const doc = JSON.parse(raw);
    expect(doc.mappings.some((m) => m.oldPath === 'video/clip.mp4' && m.newPath === 'video/clip.webm')).toBe(true);

    const html = await fs.readFile(path.join(landing, 'index.html'), 'utf8');
    expect(html).toContain('source src="video/clip.webm"');
    expect(html).toContain('poster="images/poster-old.webp"');
    expect(html).not.toContain('video/clip.mp4');
    expect(html).not.toContain('images/poster-old.jpg');

    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('rewrites <video src> to converted webm', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-052-video-src-'));
    const landing = path.join(tmp, 'land');
    await fs.mkdir(path.join(landing, 'video'), { recursive: true });
    await fs.writeFile(
      path.join(landing, 'index.html'),
      '<!DOCTYPE html><html><body><video src="video/clip.mp4"></video></body></html>',
      'utf8',
    );

    const ctx = {
      paths: {
        landingDir: landing,
        outputDir: tmp,
        projectName: 'proj',
      },
      flags: { dryRun: false, skipMedia: false },
      logger: { info() {}, warn() {}, error() {}, debug() {}, chalk: { green: (s) => s } },
      stats: {
        media: {
          images: [],
          videos: [{ from: 'video/clip.mp4', to: 'video/clip.webm' }],
          imageUsedInByOldPath: {},
          rasterNameConflicts: 0,
        },
        responsiveSrcset: {},
        imageMappingNameConflicts: 0,
      },
      config: { media: { responsiveSrcset: false } },
      warnings: [],
      errors: [],
      addWarning() {},
      addError() {},
    };

    const step = new UpdateImageReferencesStep();
    await step.run(ctx);

    const html = await fs.readFile(path.join(landing, 'index.html'), 'utf8');
    expect(html).toContain('video/clip.webm');
    expect(html).not.toContain('video/clip.mp4');

    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('rewrites encoded video refs via decoded mapping key', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-052-video-encoded-'));
    const landing = path.join(tmp, 'land');
    await fs.mkdir(path.join(landing, 'video'), { recursive: true });
    await fs.writeFile(
      path.join(landing, 'index.html'),
      '<!DOCTYPE html><html><body><video src="%2E%2E%2Fupload%2Fuploads%2F6976517f6499f%2Emp4"></video></body></html>',
      'utf8',
    );

    const ctx = {
      paths: {
        landingDir: landing,
        outputDir: tmp,
        projectName: 'proj',
      },
      flags: { dryRun: false, skipMedia: false },
      logger: { info() {}, warn() {}, error() {}, debug() {}, chalk: { green: (s) => s } },
      stats: {
        media: {
          images: [],
          videos: [{ from: '../upload/uploads/6976517f6499f.mp4', to: 'video/clip.webm' }],
          imageUsedInByOldPath: {},
          rasterNameConflicts: 0,
        },
        responsiveSrcset: {},
        imageMappingNameConflicts: 0,
      },
      config: { media: { responsiveSrcset: false } },
      warnings: [],
      errors: [],
      addWarning() {},
      addError() {},
    };

    const step = new UpdateImageReferencesStep();
    await step.run(ctx);

    const html = await fs.readFile(path.join(landing, 'index.html'), 'utf8');
    expect(html).toContain('video/clip.webm');
    expect(html).not.toContain('%2E%2E%2Fupload%2Fuploads%2F6976517f6499f%2Emp4');

    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('rewrites surviving encoded traversal source/img refs to canonical folders', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-052-encoded-canonical-'));
    const landing = path.join(tmp, 'land');
    await fs.mkdir(path.join(landing, 'video'), { recursive: true });
    await fs.mkdir(path.join(landing, 'images'), { recursive: true });
    await fs.writeFile(
      path.join(landing, 'index.html'),
      [
        '<!DOCTYPE html><html><body>',
        '<video><source src="%2E%2E%2Fupload%2Fuploads%2F6976517f6499f%2Emp4" type="video/mp4"/></video>',
        '<img src="%2E%2E%2Fupload%2Fuploads%2F6976517f6499f%2Ewebp" alt="preview"/>',
        '</body></html>',
      ].join(''),
      'utf8',
    );

    const ctx = {
      paths: {
        landingDir: landing,
        outputDir: tmp,
        projectName: 'proj',
      },
      flags: { dryRun: false, skipMedia: false },
      logger: { info() {}, warn() {}, error() {}, debug() {}, chalk: { green: (s) => s } },
      stats: {
        media: {
          images: [{
            from: '../upload/uploads/6976517f6499f.webp',
            to: 'images/.._upload_uploads_6976517f6499f.webp',
          }],
          videos: [{
            from: '../upload/uploads/6976517f6499f.mp4',
            to: 'video/.._upload_uploads_6976517f6499f.webm',
          }],
          imageUsedInByOldPath: { '../upload/uploads/6976517f6499f.webp': ['index.html'] },
          rasterNameConflicts: 0,
        },
        responsiveSrcset: {},
        imageMappingNameConflicts: 0,
      },
      config: { media: { responsiveSrcset: false } },
      warnings: [],
      errors: [],
      addWarning() {},
      addError() {},
    };

    const step = new UpdateImageReferencesStep();
    await step.run(ctx);

    const html = await fs.readFile(path.join(landing, 'index.html'), 'utf8');
    expect(html).toContain('source src="video/.._upload_uploads_6976517f6499f.webm"');
    expect(html).toContain('img src="images/.._upload_uploads_6976517f6499f.webp"');
    expect(html).not.toContain('%2E%2E%2Fupload%2Fuploads%2F6976517f6499f%2Emp4');
    expect(html).not.toContain('%2E%2E%2Fupload%2Fuploads%2F6976517f6499f%2Ewebp');

    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('maps named video refs to numbered webm assets (Spain scrape layout)', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-052-numbered-'));
    const landing = path.join(tmp, 'land');
    await fs.mkdir(landing, { recursive: true });
    for (let i = 1; i <= 5; i++) {
      await fs.writeFile(path.join(landing, `${i}.webm`), `webm-${i}`, 'utf8');
    }
    await fs.writeFile(
      path.join(landing, 'index.html'),
      [
        '<!DOCTYPE html><html><body>',
        '<video poster="new_poster-main.png"><source src="main.mp4" type="video/mp4"/></video>',
        '<video poster="bill.jpg"><source src="bill.mp4" type="video/mp4" srcset="./images/"/></video>',
        '<video poster="review1.jpg"><source src="review1.mp4" type="video/mp4" srcset="./images/"/></video>',
        '<video poster="review2.jpg"><source src="review2.mp4" type="video/mp4" srcset="./images/"/></video>',
        '<video poster="review3.jpg"><source src="review3.mp4" type="video/mp4" srcset="./images/"/></video>',
        '</body></html>',
      ].join(''),
      'utf8',
    );

    const baseCtx = {
      paths: { landingDir: landing, outputDir: tmp, projectName: 'spain-num' },
      flags: { dryRun: false, skipMedia: false },
      logger: { info() {}, warn() {}, error() {}, debug() {}, chalk: { green: (s) => s } },
      warnings: [],
      errors: [],
      addWarning() {},
      addError() {},
    };

    await new FixBrokenRefsStep().run({ ...baseCtx, stats: {} });
    const after047 = await fs.readFile(path.join(landing, 'index.html'), 'utf8');
    expect(after047).toContain('source src="bill.mp4"');
    expect(after047).not.toContain('srcset="./images/"');

    const updateCtx = {
      ...baseCtx,
      stats: {
        media: {
          images: [],
          videos: [
            { from: '1.mp4', to: '1.webm' },
            { from: '2.mp4', to: '2.webm' },
            { from: '3.mp4', to: '3.webm' },
            { from: '4.mp4', to: '4.webm' },
            { from: '5.mp4', to: '5.webm' },
          ],
          imageUsedInByOldPath: {},
          rasterNameConflicts: 0,
        },
        responsiveSrcset: {},
        imageMappingNameConflicts: 0,
      },
      config: { media: { responsiveSrcset: false } },
    };
    await new UpdateImageReferencesStep().run(updateCtx);

    const after052 = await fs.readFile(path.join(landing, 'index.html'), 'utf8');
    expect(after052).toContain('source src="1.webm"');
    expect(after052).toContain('source src="2.webm"');
    expect(after052).toContain('source src="5.webm"');
    expect(after052).not.toContain('main.mp4');
    expect(after052).not.toContain('review3.mp4');

    const mapRaw = await fs.readFile(path.join(tmp, 'image-mapping.json'), 'utf8');
    const doc = JSON.parse(mapRaw);
    expect(doc.mappings.some((m) => m.oldPath === 'main.mp4' && m.newPath === '1.webm')).toBe(true);

    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('047 then 052 Spain-like: webm source and poster webp', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-047-052-spain-'));
    const landing = path.join(tmp, 'land');
    await fs.mkdir(path.join(landing, 'video'), { recursive: true });
    await fs.mkdir(path.join(landing, 'images'), { recursive: true });
    await fs.writeFile(path.join(landing, 'video', 'main.webm'), 'webm-bytes', 'utf8');
    await fs.writeFile(path.join(landing, 'images', 'main.webp'), 'poster-bytes', 'utf8');
    await fs.writeFile(
      path.join(landing, 'index.html'),
      [
        '<!DOCTYPE html><html><body>',
        '<video poster="images/main.jpg">',
        '  <source src="video/main.mp4" type="video/mp4"/>',
        '</video>',
        '</body></html>',
      ].join(''),
      'utf8',
    );

    const baseCtx = {
      paths: { landingDir: landing, outputDir: tmp, projectName: 'spain' },
      flags: { dryRun: false, skipMedia: false },
      logger: { info() {}, warn() {}, error() {}, debug() {}, chalk: { green: (s) => s } },
      warnings: [],
      errors: [],
      addWarning() {},
      addError() {},
    };

    await new FixBrokenRefsStep().run({ ...baseCtx, stats: {} });

    const after047 = await fs.readFile(path.join(landing, 'index.html'), 'utf8');
    expect(after047).toContain('video/main.mp4');
    expect(after047).toContain('images/main.jpg');

    const updateCtx = {
      ...baseCtx,
      stats: {
        media: {
          images: [{ from: 'images/main.jpg', to: 'images/main.webp' }],
          videos: [{ from: 'video/main.mp4', to: 'video/main.webm' }],
          imageUsedInByOldPath: { 'images/main.jpg': ['index.html'] },
          rasterNameConflicts: 0,
        },
        responsiveSrcset: {},
        imageMappingNameConflicts: 0,
      },
      config: { media: { responsiveSrcset: false } },
    };
    await new UpdateImageReferencesStep().run(updateCtx);

    const after052 = await fs.readFile(path.join(landing, 'index.html'), 'utf8');
    expect(after052).toContain('source src="video/main.webm"');
    expect(after052).toContain('type="video/webm"');
    expect(after052).toContain('poster="images/main.webp"');
    expect(after052).not.toContain('video/main.mp4');
    expect(after052).not.toContain('images/main.jpg');
    expect(after052).not.toContain('data-broken-ref');

    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('preserves encoded traversal <source> in 047 and rewrites to mapped webm in 052', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-047-052-source-'));
    const landing = path.join(tmp, 'land');
    await fs.mkdir(path.join(landing, 'video'), { recursive: true });
    const encoded = '%2E%2E%2Fupload%2Fuploads%2FID%2Emp4';
    await fs.writeFile(
      path.join(landing, 'index.html'),
      `<!DOCTYPE html><html><body><video><source src="${encoded}" type="video/mp4"/></video></body></html>`,
      'utf8',
    );

    const baseCtx = {
      paths: {
        landingDir: landing,
        outputDir: tmp,
        projectName: 'proj',
      },
      flags: { dryRun: false, skipMedia: false },
      logger: { info() {}, warn() {}, error() {}, debug() {}, chalk: { green: (s) => s } },
      warnings: [],
      errors: [],
      addWarning() {},
      addError() {},
    };

    const fixCtx = {
      ...baseCtx,
      stats: {},
    };
    await new FixBrokenRefsStep().run(fixCtx);
    const after047 = await fs.readFile(path.join(landing, 'index.html'), 'utf8');
    expect(after047).toContain(`source src="${encoded}"`);

    const updateCtx = {
      ...baseCtx,
      stats: {
        media: {
          images: [],
          videos: [{
            from: 'video/.._upload_uploads_ID.mp4',
            to: 'video/.._upload_uploads_ID.webm',
          }],
          imageUsedInByOldPath: {},
          rasterNameConflicts: 0,
        },
        responsiveSrcset: {},
        imageMappingNameConflicts: 0,
      },
      config: { media: { responsiveSrcset: false } },
    };
    await new UpdateImageReferencesStep().run(updateCtx);
    const after052 = await fs.readFile(path.join(landing, 'index.html'), 'utf8');
    expect(after052).toContain('source src="video/.._upload_uploads_ID.webm"');
    expect(after052).not.toContain(encoded);

    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('keeps rewritten webm and poster files reachable for prune', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-052-prune-'));
    const landing = path.join(tmp, 'land');
    await fs.mkdir(path.join(landing, 'video'), { recursive: true });
    await fs.mkdir(path.join(landing, 'images'), { recursive: true });
    await fs.writeFile(
      path.join(landing, 'index.html'),
      '<!DOCTYPE html><html><body><video src="video/clip.mp4" poster="images/poster-old.jpg"></video></body></html>',
      'utf8',
    );
    await fs.writeFile(path.join(landing, 'video', 'clip.webm'), 'webm-bytes');
    await fs.writeFile(path.join(landing, 'images', 'poster.webp'), 'poster-bytes');

    const ctx = {
      paths: {
        landingDir: landing,
        outputDir: tmp,
        projectName: 'proj',
      },
      flags: { dryRun: false, skipMedia: false },
      logger: { info() {}, warn() {}, error() {}, debug() {}, chalk: { green: (s) => s } },
      stats: {
        media: {
          images: [{ from: 'images/poster-old.jpg', to: 'images/poster.webp' }],
          videos: [{ from: 'video/clip.mp4', to: 'video/clip.webm' }],
          imageUsedInByOldPath: { 'images/poster-old.jpg': ['index.html'] },
          rasterNameConflicts: 0,
        },
        responsiveSrcset: {},
        imageMappingNameConflicts: 0,
      },
      config: { media: { responsiveSrcset: false } },
      warnings: [],
      errors: [],
      addWarning() {},
      addError() {},
    };

    const updateStep = new UpdateImageReferencesStep();
    await updateStep.run(ctx);
    const pruneStep = new PruneStep();
    await pruneStep.run(ctx);

    await expect(fs.stat(path.join(landing, 'video', 'clip.webm'))).resolves.toBeTruthy();
    await expect(fs.stat(path.join(landing, 'images', 'poster.webp'))).resolves.toBeTruthy();

    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('repairs videos that only have data-broken-ref using numbered webm order', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-052-broken-only-'));
    const landing = path.join(tmp, 'land');
    await fs.mkdir(path.join(landing, 'video'), { recursive: true });
    for (let i = 1; i <= 3; i++) {
      await fs.writeFile(path.join(landing, 'video', `${i}.webm`), `webm-${i}`, 'utf8');
    }
    await fs.writeFile(
      path.join(landing, 'index.html'),
      [
        '<!DOCTYPE html><html><body>',
        '<video data-broken-ref="new_poster-main.png"></video>',
        '<video data-broken-ref="bill.jpg"></video>',
        '<video data-broken-ref="review1.jpg"></video>',
        '</body></html>',
      ].join(''),
      'utf8',
    );

    const ctx = {
      paths: { landingDir: landing, outputDir: tmp, projectName: 'spain-broken-only' },
      flags: { dryRun: false, skipMedia: false },
      logger: { info() {}, warn() {}, error() {}, debug() {}, chalk: { green: (s) => s } },
      stats: {
        media: {
          images: [],
          videos: [
            { from: 'video/1.mp4', to: 'video/1.webm' },
            { from: 'video/2.mp4', to: 'video/2.webm' },
            { from: 'video/3.mp4', to: 'video/3.webm' },
          ],
          imageUsedInByOldPath: {},
          rasterNameConflicts: 0,
        },
        responsiveSrcset: {},
        imageMappingNameConflicts: 0,
      },
      config: { media: { responsiveSrcset: false } },
      warnings: [],
      errors: [],
      addWarning() {},
      addError() {},
    };

    await new UpdateImageReferencesStep().run(ctx);

    const out = await fs.readFile(path.join(landing, 'index.html'), 'utf8');
    expect(out).toContain('source src="./video/1.webm" type="video/webm"');
    expect(out).toContain('source src="./video/2.webm" type="video/webm"');
    expect(out).toContain('source src="./video/3.webm" type="video/webm"');
    expect(out).not.toContain('data-broken-ref=');

    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('prune keeps flattened alias referenced by encoded ref', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-052-prune-encoded-'));
    const landing = path.join(tmp, 'land');
    await fs.mkdir(path.join(landing, 'video'), { recursive: true });
    await fs.writeFile(
      path.join(landing, 'video', 'page.html'),
      '<!DOCTYPE html><html><body><video src="%2E%2E%2Fupload%2Fuploads%2F6976517f6499f%2Emp4"></video></body></html>',
      'utf8',
    );
    await fs.writeFile(
      path.join(landing, 'video', '.._upload_uploads_6976517f6499f.mp4'),
      'mp4-bytes',
      'utf8',
    );

    const pruneCtx = {
      paths: { landingDir: landing },
      flags: { dryRun: false },
      logger: { info() {}, warn() {}, error() {}, debug() {} },
      stats: {},
      addWarning() {},
    };
    const pruneStep = new PruneStep();
    await pruneStep.run(pruneCtx);

    await expect(
      fs.stat(path.join(landing, 'video', '.._upload_uploads_6976517f6499f.mp4')),
    ).resolves.toBeTruthy();

    await fs.rm(tmp, { recursive: true, force: true });
  });
});
