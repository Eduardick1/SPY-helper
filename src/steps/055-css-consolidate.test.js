import { describe, it, expect } from 'vitest';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import { CssConsolidateStep } from './055-css-consolidate.js';
import { loadConfig } from '../config/loader.js';

function makeCtx(landingDir, config) {
  return {
    paths: { landingDir },
    flags: { dryRun: false, skipCssPurge: false },
    config,
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    stats: {},
    addWarning() {},
  };
}

describe('CssConsolidateStep Viafoura safelist', () => {
  it('keeps vf-* and pin-line rules after PurgeCSS when HTML only has a minimal comments shell', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-css-vf-'));
    try {
      const cssPath = path.join(tmp, 'widget.css');
      const htmlPath = path.join(tmp, 'index.html');
      await fs.writeFile(
        cssPath,
        [
          '.viafoura .vf-comment-header { display: flex; }',
          '.viafoura .vf-thread { margin: 0; }',
          '.viafoura .pin-line { width: 2px; }',
          '.vf-content-layout { display: grid; }',
          '.vf-comment__content { padding: 1em; }',
          '.vf3-comments { border: 0; }',
          '.cbc-vf { color: inherit; }',
          '[data-v-testhash] .vf-hidden { display: none; }',
          '.unused-landing-class { color: red; }',
        ].join('\n'),
        'utf8',
      );
      await fs.writeFile(
        htmlPath,
        [
          '<!DOCTYPE html><html><head>',
          '<link rel="stylesheet" href="./widget.css">',
          '</head><body>',
          '<div class="comments cbc-vf">',
          '  <div class="viafoura">',
          '    <header class="vf-comment-header"></header>',
          '  </div>',
          '</div>',
          '</body></html>',
        ].join('\n'),
        'utf8',
      );

      const config = await loadConfig({ configDir: path.join(tmp, 'missing-config'), flags: {} });
      await new CssConsolidateStep().run(makeCtx(tmp, config));

      const outCss = await fs.readFile(path.join(tmp, 'css', 'style.css'), 'utf8');
      expect(outCss).toContain('vf-comment-header');
      expect(outCss).toContain('vf-thread');
      expect(outCss).toContain('pin-line');
      expect(outCss).toContain('vf-content-layout');
      expect(outCss).toContain('vf-comment__content');
      expect(outCss).toContain('vf3-comments');
      expect(outCss).toContain('cbc-vf');
      expect(outCss).toContain('data-v-testhash');
      expect(outCss).not.toContain('unused-landing-class');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('keeps --default-avatar-color-* vars when HTML references them in inline styles', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-css-vf-vars-'));
    try {
      const cssPath = path.join(tmp, 'widget.css');
      const htmlPath = path.join(tmp, 'index.html');
      const avatarVars = Array.from({ length: 7 }, (_, i) => `--default-avatar-color-${i}: #000`).join('; ');
      await fs.writeFile(
        cssPath,
        `.viafoura .vf-avatar .vf-default-avatar { ${avatarVars}; }\n.unused { color: red; }`,
        'utf8',
      );
      await fs.writeFile(
        htmlPath,
        [
          '<!DOCTYPE html><html><head>',
          '<link rel="stylesheet" href="./widget.css">',
          '</head><body>',
          '<div class="viafoura">',
          '  <div class="vf-avatar">',
          '    <div class="vf-default-avatar" style="background:linear-gradient(135deg,var(--default-avatar-color-6),var(--default-avatar-color-2))"></div>',
          '  </div>',
          '</div>',
          '</body></html>',
        ].join('\n'),
        'utf8',
      );

      const config = await loadConfig({ configDir: path.join(tmp, 'missing-config'), flags: {} });
      await new CssConsolidateStep().run(makeCtx(tmp, config));

      const outCss = await fs.readFile(path.join(tmp, 'css', 'style.css'), 'utf8');
      expect(outCss).toContain('--default-avatar-color-6');
      expect(outCss).toContain('vf-default-avatar');
      expect(outCss).not.toContain('unused');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
