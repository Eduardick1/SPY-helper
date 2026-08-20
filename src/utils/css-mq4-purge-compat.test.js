import { describe, it, expect } from 'vitest';
import { minify } from 'csso';
import { rewriteMq4WidthLtPxMedia } from './css-mq4-purge-compat.js';

describe('rewriteMq4WidthLtPxMedia', () => {
  it('maps width < Npx to max-width (N-1)px for integer breakpoints', () => {
    const input = '@media (width < 1025px){a{color:red}}';
    expect(rewriteMq4WidthLtPxMedia(input)).toBe('@media (max-width: 1024px){a{color:red}}');
  });

  it('handles extra whitespace and preserves other media features', () => {
    const input = '@media screen and (  width  <  1325px  ){b{display:none}}';
    expect(rewriteMq4WidthLtPxMedia(input)).toBe(
      '@media screen and (max-width: 1324px){b{display:none}}',
    );
  });

  it('uses calc for non-integer N', () => {
    const input = '@media (width < 1025.5px){x{y:1}}';
    expect(rewriteMq4WidthLtPxMedia(input)).toBe('@media (max-width: calc(1025.5px - 1px)){x{y:1}}');
  });

  it('does not touch unrelated @media', () => {
    const input = '@media (min-width: 800px){a{z:1}}';
    expect(rewriteMq4WidthLtPxMedia(input)).toBe(input);
  });

  it('rewrite runs before csso: csso drops raw MQ4 but keeps legacy max-width', () => {
    const raw = '@media (width < 970px){#a{b:1}}';
    expect(minify(raw, { restructure: false }).css).not.toContain('#a');
    const legacy = rewriteMq4WidthLtPxMedia(raw);
    expect(minify(legacy, { restructure: false }).css).toContain('#a');
    expect(minify(legacy, { restructure: false }).css).toContain('969px');
  });
});
