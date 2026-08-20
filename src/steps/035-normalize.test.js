import { describe, it, expect } from 'vitest';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import {
  hoistNestedFaviconToRoot,
  ensureRootFaviconLink,
  rewriteLandingReferences,
} from './035-normalize.js';

async function runFaviconNormalize(landingDir, mapping = new Map()) {
  const faviconHoisted = await hoistNestedFaviconToRoot(landingDir, mapping);
  const filesTouched = await rewriteLandingReferences(landingDir, mapping);
  const faviconLinksUpdated = await ensureRootFaviconLink(landingDir);
  return { faviconHoisted, filesTouched, faviconLinksUpdated, mapping };
}

describe('hoistNestedFaviconToRoot + rewrite + ensureRootFaviconLink', () => {
  it('moves nested favicon to root and fixes HTML link', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-norm-fav-'));
    try {
      await fs.mkdir(path.join(tmp, 'index'), { recursive: true });
      await fs.writeFile(path.join(tmp, 'index', 'favicon.ico'), 'ico-bytes', 'utf8');
      await fs.writeFile(
        path.join(tmp, 'index.html'),
        '<html><head><link rel="icon" href="./index/favicon.ico"></head><body>x</body></html>',
        'utf8',
      );

      const { faviconHoisted } = await runFaviconNormalize(tmp);
      expect(faviconHoisted).toBe(1);

      await expect(fs.access(path.join(tmp, 'favicon.ico'))).resolves.toBeUndefined();
      await expect(fs.access(path.join(tmp, 'index', 'favicon.ico'))).rejects.toThrow();

      const html = await fs.readFile(path.join(tmp, 'index.html'), 'utf8');
      expect(html).toMatch(/href=["']\.\/favicon\.ico["']/);
      expect(html).not.toContain('index/favicon.ico');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('keeps root favicon and drops nested duplicate with rewrites', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-norm-fav2-'));
    try {
      await fs.mkdir(path.join(tmp, 'index'), { recursive: true });
      await fs.writeFile(path.join(tmp, 'favicon.ico'), 'keep-root', 'utf8');
      await fs.writeFile(path.join(tmp, 'index', 'favicon.ico'), 'nested-dup', 'utf8');
      await fs.writeFile(
        path.join(tmp, 'index.html'),
        '<html><head><link rel="icon" href="./index/favicon.ico"></head><body>x</body></html>',
        'utf8',
      );

      await runFaviconNormalize(tmp);

      expect(await fs.readFile(path.join(tmp, 'favicon.ico'), 'utf8')).toBe('keep-root');
      await expect(fs.access(path.join(tmp, 'index', 'favicon.ico'))).rejects.toThrow();

      const html = await fs.readFile(path.join(tmp, 'index.html'), 'utf8');
      expect(html).toMatch(/href=["']\.\/favicon\.ico["']/);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('injects icon link when missing and nested favicon was hoisted', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-norm-fav3-'));
    try {
      await fs.mkdir(path.join(tmp, 'index'), { recursive: true });
      await fs.writeFile(path.join(tmp, 'index', 'favicon.ico'), 'ico', 'utf8');
      await fs.writeFile(
        path.join(tmp, 'index.html'),
        '<html><head></head><body>x</body></html>',
        'utf8',
      );

      await runFaviconNormalize(tmp);

      const html = await fs.readFile(path.join(tmp, 'index.html'), 'utf8');
      expect(html).toMatch(/<link[^>]+rel=["']icon["'][^>]+href=["']\.\/favicon\.ico["']/);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('does not hoist when there is no root index', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-norm-fav4-'));
    try {
      await fs.mkdir(path.join(tmp, 'index'), { recursive: true });
      await fs.writeFile(path.join(tmp, 'index', 'favicon.ico'), 'stay', 'utf8');
      await fs.writeFile(
        path.join(tmp, 'index', 'index.html'),
        '<html><head></head><body>x</body></html>',
        'utf8',
      );

      const mapping = new Map();
      const n = await hoistNestedFaviconToRoot(tmp, mapping);
      expect(n).toBe(0);
      expect(mapping.size).toBe(0);
      await expect(fs.access(path.join(tmp, 'index', 'favicon.ico'))).resolves.toBeUndefined();
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('no-ops when nested favicon is absent', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-norm-fav5-'));
    try {
      await fs.writeFile(path.join(tmp, 'index.html'), '<html><head></head><body>x</body></html>', 'utf8');

      const { faviconHoisted } = await runFaviconNormalize(tmp);
      expect(faviconHoisted).toBe(0);
      await expect(fs.access(path.join(tmp, 'favicon.ico'))).rejects.toThrow();
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
