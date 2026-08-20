import { describe, it, expect } from 'vitest';
import {
  stripCssComments,
  relaxCssBlockSeparators,
  stripJsBlockCommentsConservative,
} from './strip-code-comments.js';

describe('stripCssComments', () => {
  it('removes block comments and preserves newlines outside comments', () => {
    const src = 'a {\n  color: red;\n}\n/* gone */\nb {\n  color: blue;\n}';
    expect(stripCssComments(src)).toBe('a {\n  color: red;\n}\n\nb {\n  color: blue;\n}');
  });

  it('does not strip comment-like text inside strings', () => {
    expect(stripCssComments('x { content: "/* nope */"; }')).toBe('x { content: "/* nope */"; }');
  });
});

describe('relaxCssBlockSeparators', () => {
  it('inserts newline between adjacent }{ (common in minified CSS)', () => {
    expect(relaxCssBlockSeparators('a{b:c}{d:e}')).toBe('a{b:c}\n{d:e}\n');
  });
});

describe('stripJsBlockCommentsConservative', () => {
  it('removes block comments outside strings and templates', () => {
    const src = 'const x = 1;\n/* rm */\nconst y = 2;';
    expect(stripJsBlockCommentsConservative(src)).toBe('const x = 1;\n\nconst y = 2;');
  });

  it('keeps /* inside template literals opaque', () => {
    const src = 'const t = `hello /* kept */`;\n/* out */';
    expect(stripJsBlockCommentsConservative(src)).toBe('const t = `hello /* kept */`;\n');
  });
});
