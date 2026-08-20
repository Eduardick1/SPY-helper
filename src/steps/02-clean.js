import fs from 'node:fs/promises';
import path from 'node:path';
import { Step } from '../pipeline/Step.js';
import { transformHtmlFiles } from '../utils/html-walker.js';
import { matchPattern } from '../config/loader.js';
import {
  collectFiles,
  relPath,
} from '../utils/fs-ext.js';

const OUR_MARKER = 'data-spyowl-our';
const DEAD_JS_DIRNAME = '_dead-js';

/** Preserves scripts that use dynamic markup injection (substring-safe for writeln vs write). */
export function scriptContainsDocumentWrite(code) {
  return /document\.writeln|document\.write/.test(code ?? '');
}

function hostnameOf(src) {
  if (!src) return null;
  try {
    const url = new URL(src, 'http://_placeholder/');
    if (url.hostname === '_placeholder') return null;
    return url.hostname.toLowerCase();
  } catch {
    return null;
  }
}

function scriptBasenameFromSrc(src) {
  if (!src) return null;
  const s = String(src).trim();
  if (!s || s.startsWith('data:')) return null;
  try {
    if (s.startsWith('//') || s.startsWith('http://') || s.startsWith('https://')) {
      const u = new URL(s);
      return path.posix.basename(u.pathname || '') || null;
    }
  } catch {
    // fall through to path parsing
  }
  const noQuery = s.split('?')[0].split('#')[0];
  const base = path.posix.basename(noQuery.replace(/\\/g, '/'));
  return base || null;
}

function buildLocalTrackerBasenameSet(blacklist) {
  const raw = blacklist?.localTrackerScriptBasenames;
  const set = new Set();
  if (Array.isArray(raw)) {
    for (const n of raw) {
      const b = String(n || '').trim().toLowerCase();
      if (b) set.add(b);
    }
  }
  return set;
}

function isDeniedLocalTrackerBasename(basename, denyBasenames) {
  if (!basename) return false;
  return denyBasenames.has(String(basename).toLowerCase());
}

function stripLocalTrackerScripts($, stats, file, denyBasenames) {
  const removed = [];
  $('script[src]').each((_, el) => {
    if ($(el).attr(OUR_MARKER) !== undefined) return;
    const src = $(el).attr('src') || '';
    const host = hostnameOf(src);
    if (host) return; // external scripts handled by stripExternalScripts
    const base = scriptBasenameFromSrc(src);
    if (!base) return;
    if (!isDeniedLocalTrackerBasename(base, denyBasenames)) return;
    removed.push({ file, src, basename: base, reason: 'local-tracker-basename' });
    $(el).remove();
  });
  stats.localTrackerScripts = stats.localTrackerScripts || [];
  stats.localTrackerScripts.push(...removed);
  return removed.length;
}

async function purgeLocalTrackerFiles(landingDir, denyBasenames, stats, flags, addWarning) {
  if (!denyBasenames.size) return;
  const jsFiles = await collectFiles(landingDir, {
    extensions: ['.js', '.mjs'],
    excludeDirs: [DEAD_JS_DIRNAME, 'node_modules', '.git'],
  });
  stats.removedLocalTrackerFiles = stats.removedLocalTrackerFiles || [];
  for (const file of jsFiles) {
    const base = path.basename(file).toLowerCase();
    if (!denyBasenames.has(base)) continue;
    const rel = relPath(landingDir, file);
    try {
      const sz = await safeSize(file);
      if (!flags.dryRun) await fs.unlink(file);
      stats.removedLocalTrackerFiles.push({ file: rel, size: sz, reason: 'local-tracker-file' });
    } catch (err) {
      addWarning('clean', `Could not remove local tracker file ${rel}: ${err.message}`);
    }
  }
}

function isBlacklistedDomain(host, list) {
  if (!host) return false;
  for (const d of list) {
    const needle = d.toLowerCase();
    if (host === needle || host.endsWith(`.${needle}`) || host.endsWith(needle)) {
      return true;
    }
  }
  return false;
}

function isKeptExternalHost(host, keepHostnames) {
  if (!host) return false;
  for (const allowed of keepHostnames || []) {
    const needle = String(allowed || '').toLowerCase().trim();
    if (!needle) continue;
    if (host === needle || host.endsWith(`.${needle}`) || host.endsWith(needle)) {
      return true;
    }
  }
  return false;
}

function matchesSrcAllowPattern(src, compiledPatterns) {
  if (!src || !compiledPatterns?.length) return false;
  for (const p of compiledPatterns) {
    if (matchPattern(src, p)) return true;
  }
  return false;
}

function shouldRemoveExternalScript(host, src, policy) {
  if (!host) return false;
  if (isKeptExternalHost(host, policy.keepHostnames)) return { remove: false, reason: 'allow-host' };
  if (matchesSrcAllowPattern(src, policy.allowSrcPatterns)) return { remove: false, reason: 'allow-src-pattern' };
  if (policy.defaultDenyExternal) {
    const isKnownTracker = isBlacklistedDomain(host, policy.externalDomains);
    return {
      remove: true,
      reason: isKnownTracker ? 'default-deny-tracker-domain' : 'default-deny-unknown-external',
      risky: !isKnownTracker,
    };
  }
  if (isBlacklistedDomain(host, policy.externalDomains)) {
    return { remove: true, reason: 'domain-blacklist', risky: false };
  }
  return { remove: false, reason: 'no-match' };
}

function stripExternalScripts($, stats, file, policy) {
  const removed = [];
  $('script[src]').each((_, el) => {
    if ($(el).attr(OUR_MARKER) !== undefined) return;
    const src = $(el).attr('src') || '';
    const host = hostnameOf(src);
    const decision = shouldRemoveExternalScript(host, src, policy);
    if (host && decision.remove) {
      removed.push({
        file,
        src,
        host,
        reason: decision.reason,
        risky: Boolean(decision.risky),
      });
      $(el).remove();
    }
  });
  stats.externalScripts.push(...removed);
  for (const item of removed) {
    if (item.risky) stats.riskyExternalScripts.push(item);
  }
  return removed.length;
}

function parsePxAttr(val) {
  if (val == null || val === '') return null;
  const n = parseInt(String(val).trim(), 10);
  return Number.isFinite(n) ? n : null;
}

function imgStyleHidden(style) {
  if (!style) return false;
  const s = style.toLowerCase();
  return /display\s*:\s*none/.test(s) || /visibility\s*:\s*hidden/.test(s) || /opacity\s*:\s*0\b/.test(s);
}

/**
 * Drop tiny/hidden `<img>` tags pointing at known tracker hosts (aligns with external script blacklist).
 */
function stripForeignTrackingPixels($, stats, rel, domains) {
  if (!domains?.length) return 0;
  let n = 0;
  $('img[src]').each((_, el) => {
    if ($(el).attr(OUR_MARKER) !== undefined) return;
    const src = $(el).attr('src') || '';
    const host = hostnameOf(src);
    if (!host || !isBlacklistedDomain(host, domains)) return;
    const w = parsePxAttr($(el).attr('width'));
    const h = parsePxAttr($(el).attr('height'));
    const tiny = w !== null && h !== null && w <= 1 && h <= 1;
    const hidden = imgStyleHidden($(el).attr('style') || '');
    if (!tiny && !hidden) return;
    $(el).remove();
    n++;
    stats.trackingPixelImages = stats.trackingPixelImages || [];
    stats.trackingPixelImages.push({ file: rel, src });
  });
  return n;
}

function isObfuscatedJavaScript(code) {
  if (!code || code.length < 120) return false;
  const head = code.slice(0, 6000);
  if (/function\s+[a-z]\d*_0x[a-f0-9]{3,}\s*\(/i.test(head)) return true;
  if (/var\s+[a-z]\d*_0x[a-f0-9]{3,}\s*=/.test(head)) return true;
  if (/\b_0x[a-f0-9]{5,}\b/.test(head) && /\(function\s*\([^)]*\)\s*\{/.test(code.slice(0, 1200))) return true;
  return false;
}

export async function stripObfuscatedScripts($, stats, rel, landingDir, htmlAbsPath) {
  let n = 0;
  const fileDir = path.dirname(htmlAbsPath);
  $('script:not([src])').each((_, el) => {
    if ($(el).attr(OUR_MARKER) !== undefined) return;
    const code = $(el).html() || '';
    if (scriptContainsDocumentWrite(code)) return;
    if (isObfuscatedJavaScript(code)) {
      $(el).remove();
      n++;
      stats.obfuscatedScriptsRemoved = stats.obfuscatedScriptsRemoved || [];
      stats.obfuscatedScriptsRemoved.push({ file: rel, kind: 'inline' });
    }
  });

  const withSrc = $('script[src]').toArray();
  for (const el of withSrc) {
    const $el = $(el);
    if ($el.attr(OUR_MARKER) !== undefined) continue;
    const src = $el.attr('src') || '';
    if (!src || hostnameOf(src)) continue;
    const clean = src.split('?')[0].split('#')[0];
    const absJs = path.resolve(fileDir, clean);
    const land = path.resolve(landingDir);
    if (!absJs.startsWith(land)) continue;
    let code = '';
    try {
      code = await fs.readFile(absJs, 'utf8');
    } catch {
      continue;
    }
    if (scriptContainsDocumentWrite(code)) continue;
    if (isObfuscatedJavaScript(code)) {
      $el.remove();
      n++;
      stats.obfuscatedScriptsRemoved = stats.obfuscatedScriptsRemoved || [];
      stats.obfuscatedScriptsRemoved.push({
        file: rel,
        kind: 'local-src',
        removedScript: relPath(landingDir, absJs),
      });
    }
  }
  return n;
}

export function stripInlineScripts($, stats, file, compiledPatterns) {
  const removed = [];
  $('script:not([src])').each((_, el) => {
    if ($(el).attr(OUR_MARKER) !== undefined) return;
    const code = $(el).html() || '';
    for (const p of compiledPatterns) {
      if (matchPattern(code, p)) {
        if (scriptContainsDocumentWrite(code)) break;
        removed.push({
          file,
          pattern: p.source,
          preview: code.trim().slice(0, 80),
        });
        $(el).remove();
        break;
      }
    }
  });
  stats.inlineScripts.push(...removed);
  return removed.length;
}

function stripComments($, stats, file, compiledPatterns) {
  let removed = 0;
  const walk = (nodes) => {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const node = nodes[i];
      if (node.type === 'comment') {
        const text = node.data || '';
        for (const p of compiledPatterns) {
          if (matchPattern(text, p)) {
            $(node).remove();
            removed++;
            break;
          }
        }
      } else if (node.children && node.children.length) {
        walk(node.children);
      }
    }
  };
  walk($.root()[0].children || []);
  stats.commentsRemoved += removed;
  if (removed) stats.commentsByFile.push({ file, count: removed });
  return removed;
}

/**
 * Collect every JS reference found in HTML / CSS / JS files under landingDir.
 * Returns Set<relPath-from-landingDir>.
 */
async function collectJsReferences(landingDir) {
  const refs = new Set();
  const basenameHits = new Set();
  const scanFiles = await collectFiles(landingDir, {
    extensions: ['.html', '.htm', '.css', '.js', '.mjs'],
    excludeDirs: [DEAD_JS_DIRNAME, 'node_modules', '.git'],
  });

  const jsRefRe = /(?:["'(\s=,:])([^"'()\s=,:<>]{1,512}?\.m?js)(?:["')\s,])/gi;
  const importRe = /(?:from|require|import)\s*\(?\s*["']([^"']+?\.m?js)["']/gi;

  for (const file of scanFiles) {
    const content = await fs.readFile(file, 'utf8').catch(() => '');
    const dir = path.dirname(file);
    let m;
    while ((m = jsRefRe.exec(content)) !== null) {
      const hit = m[1];
      if (hit.startsWith('http://') || hit.startsWith('https://') || hit.startsWith('//')) continue;
      const resolved = path.resolve(dir, hit.split('?')[0].split('#')[0]);
      refs.add(path.normalize(resolved));
      basenameHits.add(path.basename(hit).toLowerCase());
    }
    jsRefRe.lastIndex = 0;
    while ((m = importRe.exec(content)) !== null) {
      const hit = m[1];
      if (hit.startsWith('http://') || hit.startsWith('https://') || hit.startsWith('//')) continue;
      const resolved = path.resolve(dir, hit);
      refs.add(path.normalize(resolved));
      basenameHits.add(path.basename(hit).toLowerCase());
    }
    importRe.lastIndex = 0;
  }
  return { refs, basenameHits };
}

async function findDeadJs(landingDir, blacklistDeadJs) {
  if (!blacklistDeadJs || blacklistDeadJs.enabled === false) return [];
  const jsFiles = await collectFiles(landingDir, {
    extensions: ['.js', '.mjs'],
    excludeDirs: [DEAD_JS_DIRNAME, 'node_modules', '.git'],
  });
  const { refs, basenameHits } = await collectJsReferences(landingDir);

  const whitelistPrefixes = (blacklistDeadJs.whitelistPrefixes || []).map(p => p.replace(/\\/g, '/'));
  const whitelistBasenames = (blacklistDeadJs.whitelistBasenames || []).map(b => b.toLowerCase());

  const dead = [];
  for (const file of jsFiles) {
    const norm = path.normalize(file);
    if (refs.has(norm)) continue;
    const rel = relPath(landingDir, file);
    const base = path.basename(file).toLowerCase();

    if (whitelistBasenames.includes(base)) continue;
    if (whitelistPrefixes.some(prefix => rel.startsWith(prefix))) continue;
    if (basenameHits.has(base)) continue; // referenced somewhere by basename
    dead.push(file);
  }
  return dead;
}

export class CleanStep extends Step {
  get name() { return 'clean'; }
  get order() { return 20; }

  async run(ctx) {
    const { landingDir } = ctx.paths;
    const { logger, flags, config } = ctx;
    const blacklist = config.blacklist || {};

    if (!landingDir) throw new Error('CleanStep: landingDir is not set');

    const stats = {
      externalScripts: [],
      riskyExternalScripts: [],
      localTrackerScripts: [],
      removedLocalTrackerFiles: [],
      inlineScripts: [],
      trackingPixelImages: [],
      obfuscatedScriptsRemoved: [],
      commentsRemoved: 0,
      commentsByFile: [],
      deadJsFiles: [],
      htmlDumpsRemoved: 0,
      riskWarnings: [],
    };

    const keepHostnames = new Set([
      ...(blacklist.keepExternalScriptHostnames || []),
      ...(blacklist.allowExternalScriptHostnames || []),
    ]);
    const externalPolicy = {
      defaultDenyExternal:
        blacklist.defaultDenyExternalScripts !== false &&
        blacklist.removeAllExternalScripts !== false,
      keepHostnames: Array.from(keepHostnames),
      externalDomains: blacklist.externalDomains || [],
      allowSrcPatterns: blacklist.compiledAllowExternalScriptSrcPatterns || [],
    };
    const denyLocalTrackerBasenames = buildLocalTrackerBasenameSet(blacklist);
    const inlinePatterns = blacklist.compiledInlinePatterns || [];
    const commentPatterns = blacklist.compiledCommentPatterns || [];
    const htmlDumpPatterns = flags.stripHtmlConsoleDumps === false
      ? []
      : (blacklist.compiledHtmlDumpPatterns || []);
    const combinedInlinePatterns = [...inlinePatterns, ...htmlDumpPatterns];

    await transformHtmlFiles(landingDir, async ($, meta) => {
      const rel = meta.relPath;
      const htmlAbsPath = meta.filePath;
      let changed = 0;
      changed += stripExternalScripts($, stats, rel, externalPolicy);
      changed += stripLocalTrackerScripts($, stats, rel, denyLocalTrackerBasenames);
      changed += stripForeignTrackingPixels($, stats, rel, blacklist.externalDomains || []);
      changed += await stripObfuscatedScripts($, stats, rel, landingDir, htmlAbsPath);
      const beforeInline = stats.inlineScripts.length;
      changed += stripInlineScripts($, stats, rel, combinedInlinePatterns);
      // Tally how many inline removals matched an html-dump pattern specifically.
      if (htmlDumpPatterns.length) {
        const addedNow = stats.inlineScripts.slice(beforeInline);
        for (const rec of addedNow) {
          if (htmlDumpPatterns.some(p => p.source === rec.pattern)) {
            stats.htmlDumpsRemoved++;
          }
        }
      }
      changed += stripComments($, stats, rel, commentPatterns);
      return !flags.dryRun && changed > 0;
    });

    await purgeLocalTrackerFiles(landingDir, denyLocalTrackerBasenames, stats, flags, (step, msg) => {
      ctx.addWarning(step, msg);
    });

    const dead = await findDeadJs(landingDir, blacklist.deadJs);
    if (dead.length) {
      for (const file of dead) {
        const rel = relPath(landingDir, file);
        stats.deadJsFiles.push({ file: rel, size: await safeSize(file) });
        if (!flags.dryRun) {
          try {
            await fs.unlink(file);
          } catch (err) {
            ctx.addWarning('clean', `Could not remove dead JS ${rel}: ${err.message}`);
          }
        }
      }
    }

    if (stats.riskyExternalScripts.length) {
      const byHost = new Map();
      for (const item of stats.riskyExternalScripts) {
        const host = item.host || 'unknown-host';
        byHost.set(host, (byHost.get(host) || 0) + 1);
      }
      const maxWarnings = 20;
      let emitted = 0;
      for (const [host, count] of byHost) {
        if (emitted >= maxWarnings) break;
        const message =
          `Risky removal: removed ${count} external script(s) from non-tracker host "${host}" ` +
          `by default-deny policy. Add allowExternalScriptHostnames/allowExternalScriptSrcPatterns if this host is required.`;
        stats.riskWarnings.push({ type: 'risky_external_script_removal', host, count, message });
        ctx.addWarning('clean', message);
        emitted++;
      }
      if (byHost.size > maxWarnings) {
        const suppressed = byHost.size - maxWarnings;
        const summaryMessage =
          `Suppressed ${suppressed} additional risky-removal warning(s) in log; ` +
          `see stats.clean.riskyExternalScripts in README.md for full details.`;
        stats.riskWarnings.push({
          type: 'risky_external_script_removal_suppressed',
          suppressedHosts: suppressed,
          message: summaryMessage,
        });
        ctx.addWarning('clean', summaryMessage);
      }
    }

    ctx.stats.clean = stats;
    logger.info(
      `Cleaned: ${stats.externalScripts.length} external, ${stats.inlineScripts.length} inline, ` +
      `${stats.commentsRemoved} comments, ${stats.deadJsFiles.length} dead JS`,
    );
  }
}

async function safeSize(file) {
  try {
    const s = await fs.stat(file);
    return s.size;
  } catch {
    return 0;
  }
}
