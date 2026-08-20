import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { loadHtml } from '../utils/html-parser.js';
import {
  scriptContainsDocumentWrite,
  stripObfuscatedScripts,
  stripInlineScripts,
} from './02-clean.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe('scriptContainsDocumentWrite', () => {
  it('detects document.write', () => {
    expect(scriptContainsDocumentWrite("foo.document.write('x')")).toBe(true);
  });

  it('detects document.writeln without double-counting write inside writeln', () => {
    expect(scriptContainsDocumentWrite('document.writeln("<hr>");')).toBe(true);
    expect(scriptContainsDocumentWrite('document.write("<hr>");')).toBe(true);
  });

  it('returns false for unrelated code', () => {
    expect(scriptContainsDocumentWrite('console.log(1)')).toBe(false);
    expect(scriptContainsDocumentWrite('')).toBe(false);
  });
});

describe('stripObfuscatedScripts preserves document.write', () => {
  it('keeps obfuscated-looking inline script when it contains document.write', async () => {
    const pad = `//${'x'.repeat(110)}`;
    const obfuscated =
      `${pad}\nfunction a1_0xabcdef(x){document.write('<p>x</p>');return x;}`;
    expect(obfuscated.length).toBeGreaterThanOrEqual(120);

    const html = `<!DOCTYPE html><html><body><script>${obfuscated}</script></body></html>`;
    const $ = loadHtml(html);
    const stats = { obfuscatedScriptsRemoved: [] };
    const landingDir = path.join(__dirname, 'fixtures-clean');
    const htmlAbsPath = path.join(landingDir, 'index.html');

    await stripObfuscatedScripts($, stats, 'index.html', landingDir, htmlAbsPath);

    expect($('script').length).toBe(1);
    expect(stats.obfuscatedScriptsRemoved?.length ?? 0).toBe(0);
  });

  it('still removes obfuscated inline script without document.write', async () => {
    const pad = `//${'x'.repeat(110)}`;
    const obfuscated = `${pad}\nfunction a1_0xabcdef(x){return x*x;}`;
    const html = `<!DOCTYPE html><html><body><script>${obfuscated}</script></body></html>`;
    const $ = loadHtml(html);
    const stats = { obfuscatedScriptsRemoved: [] };
    const landingDir = path.join(__dirname, 'fixtures-clean');
    const htmlAbsPath = path.join(landingDir, 'index.html');

    await stripObfuscatedScripts($, stats, 'index.html', landingDir, htmlAbsPath);

    expect($('script').length).toBe(0);
    expect(stats.obfuscatedScriptsRemoved?.length).toBe(1);
  });
});

describe('stripInlineScripts preserves document.write', () => {
  const trackPattern = { kind: 'substring', source: 'TRACK_REMOVE', needle: 'TRACK_REMOVE' };

  it('keeps inline script that matches cleanup pattern but contains document.write', () => {
    const html =
      '<!DOCTYPE html><html><body>' +
      "<script>void TRACK_REMOVE; document.write('<span></span>');</script>" +
      '</body></html>';
    const $ = loadHtml(html);
    const stats = { inlineScripts: [] };

    stripInlineScripts($, stats, 'x.html', [trackPattern]);

    expect($('script').length).toBe(1);
    expect(stats.inlineScripts.length).toBe(0);
  });

  it('removes matching inline script when there is no document.write', () => {
    const html =
      '<!DOCTYPE html><html><body>' +
      '<script>void TRACK_REMOVE; console.log(1);</script>' +
      '</body></html>';
    const $ = loadHtml(html);
    const stats = { inlineScripts: [] };

    stripInlineScripts($, stats, 'x.html', [trackPattern]);

    expect($('script').length).toBe(0);
    expect(stats.inlineScripts.length).toBe(1);
  });
});
