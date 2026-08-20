import { describe, it, expect } from 'vitest';
import { summarizeMinifyError } from './minify-error.js';

describe('summarizeMinifyError', () => {
  it('bounds Parse Error messages and omits huge single-line HTML payload', () => {
    const payload = 'X'.repeat(8000);
    const message = `Parse Error: ${payload}`;
    const err = new Error(message);
    err.name = 'MinifyError';

    const out = summarizeMinifyError(err, { kind: 'html' });

    expect(out.length).toBeLessThanOrEqual(480);
    expect(out).not.toContain(payload);
    expect(out).not.toContain('XXXX');
    expect(out).toContain('Parse Error');
    expect(out).toMatch(/detail omitted|…/);
  });

  it('keeps a short parse-error line without angle brackets', () => {
    const err = new Error('Parse Error: line 2 column 15');
    err.name = 'Error';
    const out = summarizeMinifyError(err, { kind: 'css' });
    expect(out).toContain('line 2');
    expect(out).toContain('column 15');
  });

  it('truncates very long non-parse messages', () => {
    const long = 'y'.repeat(600);
    const err = new Error(long);
    err.name = 'TerserError';
    const out = summarizeMinifyError(err, { kind: 'js' });
    expect(out.length).toBeLessThanOrEqual(480);
    expect(out.endsWith('…')).toBe(true);
  });
});
