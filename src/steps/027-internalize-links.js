import { Step } from '../pipeline/Step.js';
import { transformHtmlFiles } from '../utils/html-walker.js';

const OUR_MARKER = 'data-spyowl-our';

function parseUrlOrNull(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  try {
    if (s.startsWith('//')) return new URL(`https:${s}`);
    return new URL(s);
  } catch {
    return null;
  }
}

function isWhitelistedScheme(href, whitelist) {
  const s = String(href || '').trim();
  if (!s) return false;
  for (const w of whitelist) {
    if (!w) continue;
    if (s.toLowerCase().startsWith(String(w).toLowerCase())) return true;
  }
  return false;
}

function isRelative(href) {
  const s = String(href || '').trim();
  if (!s) return true;
  if (s.startsWith('#')) return true;
  if (s.startsWith('//')) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return false; // has scheme
  return true;
}

function hostMatchesKeep(host, keepHostnames) {
  if (!host || !keepHostnames?.length) return false;
  const h = host.toLowerCase();
  return keepHostnames.some(k => {
    const kk = String(k || '').toLowerCase();
    if (!kk) return false;
    return h === kk || h.endsWith(`.${kk}`);
  });
}

export class InternalizeLinksStep extends Step {
  get name() { return 'internalize-links'; }
  get order() { return 27; }

  async run(ctx) {
    const { landingDir } = ctx.paths;
    const { logger, flags, config } = ctx;
    if (!landingDir) throw new Error('InternalizeLinksStep: landingDir is not set');

    if (flags.dryRun) {
      logger.info(`[dry-run] skipping internalize-links`);
      ctx.stats.internalizeLinks = { replaced: 0, uniqueHosts: [], filesTouched: 0, dryRun: true };
      return;
    }

    const cfg = config.linkRewrite || {};
    const defaultAnchor = cfg.defaultAnchor || '#form';
    const whitelist = Array.isArray(cfg.whitelist) ? cfg.whitelist : [];
    const keepHostnames = Array.isArray(cfg.keepHostnames) ? cfg.keepHostnames : [];

    let replaced = 0;
    const hosts = new Set();
    let filesTouched = 0;

    await transformHtmlFiles(landingDir, ($, /* meta */) => {
      let changedHere = 0;
      $('a[href]').each((_, el) => {
        if ($(el).attr(OUR_MARKER) !== undefined) return;
        const orig = $(el).attr('href');
        if (orig === undefined) return;
        const trimmed = String(orig).trim();
        if (!trimmed) return;

        if (isWhitelistedScheme(trimmed, whitelist)) return;
        if (isRelative(trimmed)) return;

        const u = parseUrlOrNull(trimmed);
        if (!u) return;

        if (hostMatchesKeep(u.hostname, keepHostnames)) return;
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return;

        $(el).attr('data-original-href', trimmed);
        $(el).attr('href', defaultAnchor);
        hosts.add(u.hostname.toLowerCase());
        replaced++;
        changedHere++;
      });
      if (changedHere > 0) filesTouched++;
      return changedHere > 0;
    });

    ctx.stats.internalizeLinks = {
      replaced,
      uniqueHosts: [...hosts].sort(),
      filesTouched,
      defaultAnchor,
    };
    logger.info(
      `Internalize links: replaced ${replaced} external <a href> across ${filesTouched} file(s) → "${defaultAnchor}"`,
    );
  }
}
