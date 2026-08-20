import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from './loader.js';

describe('loadConfig', () => {
  let tmp;
  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-cfg-'));
  });
  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it('merges CONFIG_DIR files with --config (deep merge)', async () => {
    await fs.writeFile(path.join(tmp, 'media.json'), JSON.stringify({ preferAvif: true }));
    const cfgFile = path.join(tmp, 'full.json');
    await fs.writeFile(cfgFile, JSON.stringify({ media: { minBytesForWebp: 500 } }));

    const config = await loadConfig({
      configDir: tmp,
      flags: { config: cfgFile },
    });
    expect(config.media.preferAvif).toBe(true);
    expect(config.media.minBytesForWebp).toBe(500);
  });

  it('merges resource-hints.json from config dir', async () => {
    await fs.writeFile(
      path.join(tmp, 'resource-hints.json'),
      JSON.stringify({ preconnectOrigins: ['https://cdn.example.com'] }),
    );
    const config = await loadConfig({ configDir: tmp, flags: {} });
    expect(config.resourceHints.preconnectOrigins).toContain('https://cdn.example.com');
  });

  it('CLI --blacklist merges after --config (CLI layer wins last)', async () => {
    const cfgFile = path.join(tmp, 'full.json');
    await fs.writeFile(cfgFile, JSON.stringify({
      blacklist: { inlinePatterns: ['from-config'] },
    }));
    const blPath = path.join(tmp, 'cli.json');
    await fs.writeFile(blPath, JSON.stringify({
      inlinePatterns: ['from-cli'],
    }));

    const config = await loadConfig({
      configDir: tmp,
      flags: { config: cfgFile, blacklist: blPath },
    });
    expect(config.blacklist.inlinePatterns).toEqual(expect.arrayContaining(['from-config', 'from-cli']));
  });

  it('loads css-purge defaults and config-dir overrides', async () => {
    await fs.writeFile(
      path.join(tmp, 'css-purge.json'),
      JSON.stringify({
        cssSafelist: ['^hero-'],
        cssVariablesSafelist: ['^--brand-'],
      }),
    );
    const config = await loadConfig({ configDir: tmp, flags: {} });
    expect(config.cssPurge.cssSafelist).toContain('^hero-');
    expect(config.cssPurge.cssVariablesSafelist).toEqual(
      expect.arrayContaining(['^--tw-', '^--brand-']),
    );
  });
});
