import fs from 'node:fs/promises';
import path from 'node:path';
import { Step } from '../pipeline/Step.js';
import { atomicWriteFile, collectFiles, relPath } from '../utils/fs-ext.js';
import { loadHtml, renderHtml } from '../utils/html-parser.js';

const EXCLUDE = ['node_modules', '.git'];

function basenameFromHref(s) {
  if (!s) return '';
  const noQ = s.split('?')[0].split('#')[0] || '';
  return path.posix.basename(noQ.replace(/\\/g, '/')) || '';
}

function filterClassTokens(classStr, keep) {
  const parts = (classStr || '')
    .split(/\s+/)
    .map(c => c.trim())
    .filter(Boolean);
  const next = parts.filter(keep);
  return next.length ? next.join(' ') : '';
}

function shouldRemoveExternalScript($, el) {
  const src = ($(el).attr('src') || '').trim();
  if (!src || src.startsWith('data:')) return false;
  const base = basenameFromHref(src).toLowerCase();
  const lower = src.toLowerCase();
  if (/^intltelinput/i.test(base) || /intltelinput|intl-tel-input/.test(lower)) return true;
  if (/intgrtn/i.test(base) || /intgrtn/.test(lower)) return true;
  if ($(el).hasClass('iti-load-utils')) return true;
  if (base === 'utils.min.js' && /iti-load-utils|iti-load|iti-/.test($(el).attr('class') || '')) {
    return true;
  }
  return false;
}

function shouldRemoveStylesheet($, el) {
  const rel = String($(el).attr('rel') || '').toLowerCase();
  if (rel && !rel.split(/\s+/).includes('stylesheet') && !rel.split(/\s+/).includes('alternate')
    && !/intltel|intgrtn|intl-tel|tel\.css|iti\//.test(($(el).attr('href') || '').toLowerCase())) {
    return false;
  }
  const href = ($(el).attr('href') || '').trim();
  if (!href) return false;
  const base = basenameFromHref(href).toLowerCase();
  const lower = href.toLowerCase();
  if (/^intltelinput/i.test(base) || /intltelinput|intl-tel-input/.test(lower)) return true;
  if (/intgrtn/i.test(base) || /intgrtn/.test(lower)) return true;
  if (base === 'tel.css' && (/\/(intl|intgrtn|iti|tel|index)\//i.test(href) || /intltel|intgrtn|iti|intl-tel/i.test(lower))) {
    return true;
  }
  return false;
}

function isStandaloneIntgrtnStyle(text) {
  const t = (text || '').replace(/\/\*[\s\S]*?\*\//g, '').trim();
  if (!/^\s*\.intgrtn/m.test(t)) return false;
  if (/\b(body|html)\s*\{/.test(t)) return false;
  if (/\/media/i.test(t)) return false;
  if (/}\s*\.(?!intgrtn)\w/.test(t)) return false;
  if (/}\s*[#:[]/.test(t)) return false;
  return true;
}

const INLINE_STRIP = /intl-tel-input|intlTelInput|data-intl-tel-input|intgrtn\(|intgrtn\.|iti-aio|iti__/;

function shouldRemoveInlineScript(text) {
  if (!text || !INLINE_STRIP.test(text)) return false;
  if (/\bIntl\.\w/.test(text) && !/intl-tel|intlTel|intgrtn|iti__|iti-aio/.test(text)) return false;
  return true;
}

function isUnderRoot(abs, root) {
  const a = path.resolve(String(abs));
  const b = path.resolve(String(root));
  return a === b || a.startsWith(b + path.sep) || a.startsWith(b + '/');
}

function scheduleRefs($, fromAbs, landingDir, toDelete) {
  const root = path.resolve(landingDir);
  const dir = path.dirname(fromAbs);
  const add = p => {
    const abs = path.resolve(p);
    if (isUnderRoot(abs, root)) toDelete.add(abs);
  };
  $('script[src]').each((_, el) => {
    if (!shouldRemoveExternalScript($, el)) return;
    const src = $(el).attr('src') || '';
    if (!src) return;
    try {
      add(path.resolve(dir, path.normalize(src)));
    } catch { /* */ }
  });
  $('link[href]').each((_, el) => {
    if (!shouldRemoveStylesheet($, el)) return;
    const href = $(el).attr('href') || '';
    if (!href) return;
    try {
      add(path.resolve(dir, path.normalize(href)));
    } catch { /* */ }
  });
}

function stripItiAio($) {
  $('div.iti-aio, div[class~="iti-aio"]').each((_, el) => {
    const $w = $(el);
    const $tel = $w.find('input[type="tel"]').first();
    if (!$tel.length) return;
    const t0 = ($tel.attr('type') || '').toLowerCase();
    if (t0 !== 'tel') {
      const phoneRule = $tel.attr('data-step-rule') === 'phone' || $tel.attr('name') === 'phone';
      if (phoneRule) {
        $tel.attr('type', 'tel');
      } else {
        return;
      }
    }

    $tel.removeAttr('data-intl-tel-input-id');
    $tel.removeAttr('data-intl-tel');
    const cls = filterClassTokens(
      $tel.attr('class') || '',
      c => c && !/^iti($|-)/i.test(c) && c !== 'iti',
    );
    if (cls) $tel.attr('class', cls);
    else $tel.removeAttr('class');
    const st = ($tel.attr('style') || '').replace(/\s*padding-left\s*:\s*[^;]+;?/gi, '').trim();
    if (st) $tel.attr('style', st);
    else $tel.removeAttr('style');
    $w.replaceWith($tel);
  });
}

function stripClassicIti($) {
  $('div.iti.iti--container, div.iti.iti--show-flags').each((_, el) => {
    const $w = $(el);
    const $tel = $w.find('input[type="tel"]').first();
    if (!$tel.length) return;
    $tel.removeAttr('data-intl-tel-input-id');
    const cls = filterClassTokens($tel.attr('class') || '', c => c && !/^iti($|-)/i.test(c) && c !== 'iti');
    if (cls) $tel.attr('class', cls);
    else $tel.removeAttr('class');
    $w.replaceWith($tel);
  });
}

function stripBodyIti($) {
  const c = $('body').attr('class');
  if (!c) return;
  const next = filterClassTokens(
    c,
    tok => tok
      && !/^iti-mobile$/i.test(tok)
      && !/^iti--/i.test(tok)
      && !/^iti__/.test(tok)
      && !/^(intl|intltel)/i.test(tok)
      && tok !== 'iti',
  );
  if (next === c) return;
  if (next) $('body').attr('class', next);
  else $('body').removeAttr('class');
}

function stripHeadAndBody($) {
  stripBodyIti($);
  $('link[href]').each((_, el) => {
    if (shouldRemoveStylesheet($, el)) $(el).remove();
  });
  $('script[src]').each((_, el) => {
    if (shouldRemoveExternalScript($, el)) $(el).remove();
  });
  $('script').each((_, el) => {
    if ($(el).attr('src')) return;
    const t = $(el).html() || '';
    if (shouldRemoveInlineScript(t)) $(el).remove();
  });
  $('style').each((_, el) => {
    const t = $(el).html() || '';
    if (isStandaloneIntgrtnStyle(t)) $(el).remove();
  });
}

export async function deletePhoneArtifacts(landingDir, toDelete, dryRun) {
  const root = path.resolve(landingDir);
  const want = new Set();
  for (const p of toDelete) {
    if (p) want.add(path.resolve(String(p)));
  }
  const all = await collectFiles(landingDir, { excludeDirs: EXCLUDE });
  for (const f of all) {
    const base = path.basename(f);
    if (/^intlTelInput/i.test(base)) want.add(f);
    if (/^intgrtn/i.test(base)) want.add(f);
    if (base.toLowerCase() === 'tel.css') {
      let sample;
      try {
        sample = (await fs.readFile(f, 'utf8')).slice(0, 4000);
      } catch {
        continue;
      }
      if (/iti__|iti--|intltel|intgrtn|iti-mobile|\.iti\b|intl-tel/i.test(sample)) {
        want.add(f);
      }
    }
  }
  const removed = [];
  for (const abs0 of want) {
    if (!isUnderRoot(abs0, root)) continue;
    let st;
    try {
      st = await fs.stat(abs0);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    if (dryRun) {
      removed.push({ file: relPath(landingDir, abs0), size: st.size, dryRun: true });
      continue;
    }
    try {
      await fs.unlink(abs0);
      removed.push({ file: relPath(landingDir, abs0), size: st.size });
    } catch (err) {
      removed.push({ file: relPath(landingDir, abs0), error: err.message });
    }
  }
  return removed;
}

export class StripPhoneLibStep extends Step {
  get name() { return 'strip-phone-lib'; }
  get order() { return 28; }

  async run(ctx) {
    const { landingDir } = ctx.paths;
    const { logger, flags } = ctx;
    if (!landingDir) throw new Error('StripPhoneLibStep: landingDir is not set');
    const toDelete = new Set();
    const dry = !!flags.dryRun;

    const doOne = ($, filePath) => {
      const raw0 = renderHtml($);
      scheduleRefs($, filePath, landingDir, toDelete);
      stripItiAio($);
      stripClassicIti($);
      stripHeadAndBody($);
      return renderHtml($) !== raw0;
    };

    const files = await collectFiles(landingDir, {
      extensions: ['.html', '.htm'],
      excludeDirs: EXCLUDE,
    });
    let htmlTouched = 0;
    for (const file of files) {
      const raw = await fs.readFile(file, 'utf8');
      const $ = loadHtml(raw);
      const changed = doOne($, file);
      if (!changed) continue;
      htmlTouched++;
      if (!dry) {
        await atomicWriteFile(file, renderHtml($));
      }
    }

    const removed = await deletePhoneArtifacts(landingDir, toDelete, dry);

    if (dry) {
      logger?.info(
        `[dry-run] strip-phone-lib: would touch ${htmlTouched} html, ${removed.length} file deletions (refs + name patterns)`,
      );
    } else {
      logger?.info(
        `strip-phone-lib: ${htmlTouched} html file(s), ${removed.length} file(s) removed (refs + patterns)`,
      );
    }

    const seen = new Map();
    for (const r of removed) {
      if (r.file && !seen.has(r.file)) seen.set(r.file, r);
    }
    ctx.stats.stripPhoneLib = {
      htmlTouched: dry ? 0 : htmlTouched,
      htmlTouchedPlanned: htmlTouched,
      removed: [...seen.values()],
    };
  }
}

export const __test__ = {
  basenameFromHref,
  shouldRemoveExternalScript,
  shouldRemoveStylesheet,
  isStandaloneIntgrtnStyle,
  shouldRemoveInlineScript,
  stripItiAio,
  stripHeadAndBody,
  isUnderRoot,
  loadHtml,
  renderHtml,
  deletePhoneArtifacts,
};