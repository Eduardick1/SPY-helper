import { describe, it, expect } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  __test__,
  buildNumberedVideoAliasMappings,
  findNumberedVideoAssets,
} from './numbered-video-aliases.js';
import { loadHtml } from './html-parser.js';

const { collectVideoRefsInDocumentOrder } = __test__;

describe('numbered-video-aliases', () => {
  it('collects video refs in document order', () => {
    const $ = loadHtml([
      '<video poster="a.jpg"><source src="main.mp4"/></video>',
      '<video><source src="bill.mp4" srcset="./images/"/></video>',
      '<video src="review1.mp4"></video>',
    ].join(''));
    const refs = collectVideoRefsInDocumentOrder($, '.');
    expect(refs.map((r) => r.landingRel)).toEqual(['main.mp4', 'bill.mp4', 'review1.mp4']);
  });

  it('maps missing named refs to numbered converted webm by index', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'spyowl-numbered-alias-'));
    try {
      for (let i = 1; i <= 3; i++) {
        await fs.writeFile(path.join(tmp, `${i}.mp4`), `v${i}`, 'utf8');
        await fs.writeFile(path.join(tmp, `${i}.webm`), `w${i}`, 'utf8');
      }
      await fs.writeFile(
        path.join(tmp, 'index.html'),
        [
          '<video poster="main.jpg"><source src="main.mp4"/></video>',
          '<video poster="bill.jpg"><source src="bill.mp4" srcset="./images/"/></video>',
          '<video poster="r1.jpg"><source src="review1.mp4" srcset="./images/"/></video>',
        ].join(''),
        'utf8',
      );

      const numbered = await findNumberedVideoAssets(tmp);
      expect(numbered.map((n) => n.rel)).toEqual(['1.webm', '2.webm', '3.webm']);

      const aliases = await buildNumberedVideoAliasMappings(tmp, [
        { from: '1.mp4', to: '1.webm' },
        { from: '2.mp4', to: '2.webm' },
        { from: '3.mp4', to: '3.webm' },
      ]);
      expect(aliases).toEqual([
        { oldPath: 'main.mp4', newPath: '1.webm' },
        { oldPath: 'bill.mp4', newPath: '2.webm' },
        { oldPath: 'review1.mp4', newPath: '3.webm' },
      ]);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
