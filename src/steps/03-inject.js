import { Step } from '../pipeline/Step.js';
import { loadHtml } from '../utils/html-parser.js';
import { transformHtmlFiles } from '../utils/html-walker.js';
import { scriptFingerprint, linkFingerprint } from '../utils/hash.js';

const OUR_MARKER = 'data-spyowl-our';
const VALID_POSITIONS = new Set(['head-start', 'head-end', 'body-end']);

function parseTemplate(templateHtml) {
  // Wrap in a <root> so cheerio gives us top-level elements regardless of format
  const $ = loadHtml(`<div id="__spyowl_root__">${templateHtml}</div>`);
  const root = $('#__spyowl_root__');
  const elements = [];
  root.children().each((_, el) => {
    elements.push($.html(el));
  });
  // Catch elements without a marker and warn later
  const checks = [];
  root.children().each((_, el) => {
    const kind = $(el).attr(OUR_MARKER);
    checks.push({ tag: el.tagName, kind: kind || null });
  });
  return { htmlFragments: elements, checks };
}

function ensureHead($) {
  let head = $('head');
  if (head.length === 0) {
    const html = $('html');
    if (html.length === 0) {
      $.root().prepend('<html><head></head><body></body></html>');
      head = $('head');
    } else {
      html.prepend('<head></head>');
      head = $('head');
    }
  }
  return head;
}

function ensureBody($) {
  let body = $('body');
  if (body.length === 0) {
    const html = $('html');
    if (html.length === 0) {
      $.root().append('<html><head></head><body></body></html>');
      body = $('body');
    } else {
      html.append('<body></body>');
      body = $('body');
    }
  }
  return body;
}

function removeOurTags($) {
  const marker = `[${OUR_MARKER}]`;
  const removed = $(marker).length;
  $(marker).remove();
  return removed;
}

function collectTemplateFingerprints(fragments) {
  const fingerprints = new Set();
  for (const frag of fragments) {
    const $frag = loadHtml(`<div>${frag}</div>`);
    $frag('script').each((_, el) => {
      const fp = scriptFingerprint($frag, el);
      if (fp) fingerprints.add(fp);
    });
    $frag('link').each((_, el) => {
      const fp = linkFingerprint($frag, el);
      if (fp) fingerprints.add(fp);
    });
  }
  return fingerprints;
}

function removeMatchingExisting($, templateFingerprints) {
  let removed = 0;
  $('script').each((_, el) => {
    if ($(el).attr(OUR_MARKER) !== undefined) return;
    const fp = scriptFingerprint($, el);
    if (fp && templateFingerprints.has(fp)) {
      $(el).remove();
      removed++;
    }
  });
  $('link').each((_, el) => {
    if ($(el).attr(OUR_MARKER) !== undefined) return;
    const fp = linkFingerprint($, el);
    if (fp && templateFingerprints.has(fp)) {
      $(el).remove();
      removed++;
    }
  });
  return removed;
}

function insertFragments($, position, fragments) {
  if (position === 'head-start') {
    const head = ensureHead($);
    for (let i = fragments.length - 1; i >= 0; i--) head.prepend(fragments[i]);
  } else if (position === 'body-end') {
    const body = ensureBody($);
    for (const frag of fragments) body.append(frag);
  } else {
    const head = ensureHead($);
    for (const frag of fragments) head.append(frag);
  }
}

export class InjectStep extends Step {
  get name() { return 'inject'; }
  get order() { return 30; }

  async run(ctx) {
    const { landingDir } = ctx.paths;
    const { logger, flags, config } = ctx;
    if (!landingDir) throw new Error('InjectStep: landingDir is not set');

    // Opt-in: step runs only when --inject-our-scripts (or LANDING_PROCESSOR_INJECT=1) is set.
    // We still record a stats entry so the finalize README can reflect the step as explicitly skipped.
    if (!flags.injectOurScripts) {
      ctx.stats.inject = {
        skipped: 'flag-off',
        scriptsAdded: 0,
        dedupedFromSurvivors: 0,
        position: null,
        byKind: {},
        perFile: [],
      };
      logger.info('Inject skipped (use --inject-our-scripts or LANDING_PROCESSOR_INJECT=1)');
      return;
    }

    const template = config.ourScripts || '';
    if (!template.trim()) {
      ctx.addWarning('inject', 'our-scripts template is empty - nothing to inject');
      ctx.stats.inject = { scriptsAdded: 0, dedupedFromSurvivors: 0, position: null, byKind: {}, perFile: [] };
      return;
    }

    const position = config.injectPosition || 'head-end';
    if (!VALID_POSITIONS.has(position)) {
      throw new Error(`Invalid injectPosition "${position}", expected one of: ${[...VALID_POSITIONS].join(', ')}`);
    }

    const { htmlFragments, checks } = parseTemplate(template);
    for (const c of checks) {
      if (!c.kind) {
        ctx.addWarning('inject', `Top-level <${c.tag}> in our-scripts template is missing ${OUR_MARKER} attribute`);
      }
    }

    const byKind = {};
    for (const c of checks) {
      if (c.kind) byKind[c.kind] = (byKind[c.kind] || 0) + 1;
    }

    const templateFingerprints = collectTemplateFingerprints(htmlFragments);

    const perFile = [];
    let totalAdded = 0;
    let totalDeduped = 0;

    await transformHtmlFiles(landingDir, ($, meta) => {
      const removedOur = removeOurTags($);
      const dedupedSurvivors = removeMatchingExisting($, templateFingerprints);
      if (!flags.dryRun) {
        insertFragments($, position, htmlFragments);
      }
      const added = htmlFragments.length;
      totalAdded += added;
      totalDeduped += dedupedSurvivors;
      perFile.push({
        file: meta.relPath,
        removedOurTags: removedOur,
        dedupedSurvivors,
        added,
      });
      return !flags.dryRun;
    });

    ctx.stats.inject = {
      scriptsAdded: totalAdded,
      dedupedFromSurvivors: totalDeduped,
      position,
      byKind,
      perFile,
    };
    logger.info(
      `Injected ${htmlFragments.length} elements × ${perFile.length} HTML file(s) ` +
      `(deduped ${totalDeduped} stragglers)`,
    );
  }
}
