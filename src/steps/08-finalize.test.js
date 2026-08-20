import { describe, it, expect } from 'vitest';
import { __test__ } from './08-finalize.js';

const { renderOutputReadme, renderUnpackSource } = __test__;

describe('renderUnpackSource', () => {
  it('formats MHTML source with file stats', () => {
    expect(
      renderUnpackSource({
        unpack: {
          sourceKind: 'mhtml',
          sourceName: 'archive_landing.mhtml',
          extractedFiles: 12,
          totalBytes: 2048,
        },
      }),
    ).toBe('**Источник:** MHTML `archive_landing.mhtml` (12 файлов, 2.00 KB)');
  });

  it('formats ZIP and folder kinds', () => {
    expect(
      renderUnpackSource({
        unpack: { sourceKind: 'zip', sourceName: 'site.zip', extractedFiles: 3, totalBytes: 500 },
      }),
    ).toBe('**Источник:** ZIP `site.zip` (3 файлов, 500 B)');

    expect(
      renderUnpackSource({
        unpack: { sourceKind: 'dir', sourceName: 'input', extractedFiles: 8, totalBytes: 1024 },
      }),
    ).toBe('**Источник:** папка `input` (8 файлов, 1.00 KB)');
  });

  it('returns empty when unpack stats are missing', () => {
    expect(renderUnpackSource({})).toBe('');
    expect(renderUnpackSource({ unpack: {} })).toBe('');
  });
});

describe('renderOutputReadme', () => {
  it('includes unpack source line in summary', () => {
    const md = renderOutputReadme(
      {
        startedAt: '2026-06-16T12:00:00.000Z',
        unpack: {
          sourceKind: 'mhtml',
          sourceName: 'archive_landing.mhtml',
          extractedFiles: 5,
          totalBytes: 4096,
        },
      },
      [],
      '1.2.3',
      { paths: { projectName: 'demo' }, stats: {}, errors: [] },
    );
    expect(md).toContain('**Источник:** MHTML `archive_landing.mhtml` (5 файлов, 4.00 KB)');
  });
});
