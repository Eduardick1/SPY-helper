import { describe, it, expect } from 'vitest';
import {
  looksLikeGetDateCallScript,
  shouldExtractInlineScriptBody,
} from './045-extract-inline.js';

describe('looksLikeGetDateCallScript', () => {
  it('detects getDate-only inline bodies (leave inline, do not extract)', () => {
    expect(looksLikeGetDateCallScript('getDate(-3);')).toBe(true);
    expect(looksLikeGetDateCallScript('getDate(1);')).toBe(true);
    expect(looksLikeGetDateCallScript(' getDate(1);\ngetDate(-3); ')).toBe(true);
  });

  it('returns false when other code remains after stripping getDate calls', () => {
    expect(looksLikeGetDateCallScript('')).toBe(false);
    expect(looksLikeGetDateCallScript('console.log(1);')).toBe(false);
    expect(looksLikeGetDateCallScript('getDate(-3); other();')).toBe(false);
  });
});

describe('shouldExtractInlineScriptBody', () => {
  it('leaves short one-liners (at most 100 trimmed chars and at most 5 non-empty lines)', () => {
    expect(shouldExtractInlineScriptBody('alert(1);')).toBe(false);
    expect(shouldExtractInlineScriptBody('x'.repeat(100))).toBe(false);
  });

  it('extracts when trimmed length is strictly greater than 100', () => {
    expect(shouldExtractInlineScriptBody('x'.repeat(101))).toBe(true);
    expect(shouldExtractInlineScriptBody(`  ${'y'.repeat(101)}  `)).toBe(true);
  });

  it('extracts when non-empty line count is strictly greater than 5', () => {
    const five = ['a', 'b', 'c', 'd', 'e'].join('\n');
    expect(shouldExtractInlineScriptBody(five)).toBe(false);
    const six = ['a', 'b', 'c', 'd', 'e', 'f'].join('\n');
    expect(shouldExtractInlineScriptBody(six)).toBe(true);
  });

  it('ignores blank lines when counting lines', () => {
    const body = 'a\n\nb\n\nc\n\nd\n\ne\n\nf';
    expect(shouldExtractInlineScriptBody(body)).toBe(true);
  });

  it('exactly 5 non-empty lines stays unless char count exceeds 100', () => {
    const lines = ['x', 'x', 'x', 'x', 'x'].join('\n');
    expect(shouldExtractInlineScriptBody(lines)).toBe(false);
    expect(lines.split(/\r?\n/).filter((l) => l.trim().length > 0).length).toBe(5);
    const fiveLinesLong = `${'x'.repeat(20)}\n${'x'.repeat(20)}\n${'x'.repeat(20)}\n${'x'.repeat(19)}\n${'x'.repeat(18)}`;
    expect(fiveLinesLong.trim().length).toBe(101);
    expect(shouldExtractInlineScriptBody(fiveLinesLong)).toBe(true);
  });
});
