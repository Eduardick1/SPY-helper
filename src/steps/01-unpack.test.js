import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  findMhtmlCandidates,
  resolveSource,
  sanitizeProjectName,
} from './01-unpack.js';

describe('01-unpack source resolution', () => {
  it('resolveSource prefers newest MHTML over ZIP', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-unpack-src-'));
    try {
      const mhtml = path.join(tmp, 'landing.mhtml');
      const zip = path.join(tmp, 'landing.zip');
      await fs.writeFile(mhtml, 'From: test\r\nContent-Type: multipart/related; boundary="B"\r\n\r\n--B\r\nContent-Type: text/html\r\n\r\n<html></html>\r\n--B--\r\n', 'utf8');
      await fs.writeFile(zip, 'PK\x05\x06', 'binary');

      const older = Date.now() - 60_000;
      const newer = Date.now();
      await fs.utimes(zip, older / 1000, older / 1000);
      await fs.utimes(mhtml, newer / 1000, newer / 1000);

      const source = await resolveSource(tmp);
      expect(source.kind).toBe('mhtml');
      expect(source.path).toBe(mhtml);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('findMhtmlCandidates returns .mht and .mhtml sorted by mtime', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-unpack-mht-'));
    try {
      const a = path.join(tmp, 'a.mht');
      const b = path.join(tmp, 'b.mhtml');
      await fs.writeFile(a, 'x', 'utf8');
      await fs.writeFile(b, 'y', 'utf8');
      const t0 = Date.now() - 120_000;
      const t1 = Date.now() - 60_000;
      await fs.utimes(a, t0 / 1000, t0 / 1000);
      await fs.utimes(b, t1 / 1000, t1 / 1000);

      const found = await findMhtmlCandidates(tmp);
      expect(found.map(f => path.basename(f.path))).toEqual(['b.mhtml', 'a.mht']);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('sanitizeProjectName strips mhtml extension', () => {
    expect(sanitizeProjectName('archive_foo.mhtml')).toBe('archive_foo');
    expect(sanitizeProjectName('page.mht')).toBe('page');
  });
});
