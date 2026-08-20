#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import { Command, Option } from 'commander';
import { createLogger } from './utils/logger.js';
import { runProcessSpyowl } from './commands/process-spyowl.js';
import { runClean } from './commands/clean.js';
import { runInject } from './commands/inject.js';
import { runMacros } from './commands/macros.js';
import { runMinify } from './commands/minify.js';
import { runDoctor } from './commands/doctor.js';
import { runLighthouseOnly } from './commands/lighthouse-only.js';
import { classifyError, classifyResult } from './errors/exit-codes.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function readPkgVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    return pkg.version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/**
 * Resolution order for inputDir / outputDir:
 *   1. --input / --output CLI flag
 *   2. LANDING_PROCESSOR_INPUT_DIR / _OUTPUT_DIR env var
 *   3. <workDir>/input and <workDir>/output   (workDir defaults to /app or $PWD)
 */
function resolvePaths(flags) {
  const workDir = flags.workDir
    ? path.resolve(flags.workDir)
    : process.env.LANDING_PROCESSOR_WORK_DIR
      ? path.resolve(process.env.LANDING_PROCESSOR_WORK_DIR)
      : process.cwd();

  const inputDir = flags.input
    ? path.resolve(flags.input)
    : process.env.LANDING_PROCESSOR_INPUT_DIR
      ? path.resolve(process.env.LANDING_PROCESSOR_INPUT_DIR)
      : path.join(workDir, 'input');

  const outputDir = flags.output
    ? path.resolve(flags.output)
    : process.env.LANDING_PROCESSOR_OUTPUT_DIR
      ? path.resolve(process.env.LANDING_PROCESSOR_OUTPUT_DIR)
      : path.join(workDir, 'output');

  return { workDir, inputDir, outputDir };
}

function buildContext(cmd) {
  const opts = cmd.optsWithGlobals();
  const flags = {
    workDir: opts.workDir,
    input: opts.input,
    output: opts.output,
    config: opts.config,
    blacklist: opts.blacklist,
    ourScripts: opts.ourScripts,
    macros: opts.macros,
    injectPosition: opts.injectPosition,
    dryRun: !!opts.dryRun,
    strictMacros: !!opts.strictMacros,
    aggressiveDeadJs: !!opts.aggressiveDeadJs,
    projectName: opts.projectName || null,
    skipMedia: !!opts.skipMedia,
    /** Opt-in Lighthouse; combined with `skipLighthouse` — if both are set, `--skip-lighthouse` wins (no run). */
    lighthouse: !!opts.lighthouse,
    skipLighthouse: !!opts.skipLighthouse,
    allowNoSandboxLighthouse: !!opts.allowNoSandboxLighthouse,
    skipFetchExternal: !!opts.skipFetchExternal,
    skipCssPurge: !!opts.skipCssPurge,
    cssSafelist: opts.cssSafelist || '',
    cssVarsSafelist: opts.cssVarsSafelist || '',
    injectOurScripts:
      !!opts.injectOurScripts ||
      process.env.LANDING_PROCESSOR_INJECT === '1' ||
      process.env.LANDING_PROCESSOR_INJECT === 'true',
    linkRewrite: opts.linkRewrite || null,
    minifyJs:
      !!opts.minifyJs ||
      process.env.LANDING_PROCESSOR_MINIFY_JS === '1' ||
      process.env.LANDING_PROCESSOR_MINIFY_JS === 'true',
    stripHtmlConsoleDumps: opts.stripHtmlConsoleDumps !== false,
    verbose: !!opts.verbose,
    quiet: !!opts.quiet,
    noColor: !!opts.noColor,
    exitCodes: opts.exitCodes || 'legacy',
    mode: opts.mode || 'process-spyowl',
  };
  // Per rule 13: console is quiet by default (only the final success/error line).
  // Verbose users opt in via --verbose. Steps still emit warn/error as needed.
  const level = flags.quiet ? 'error' : (flags.verbose ? 'debug' : 'warn');
  const logger = createLogger({ level, noColor: flags.noColor });
  const { workDir, inputDir, outputDir } = resolvePaths(flags);
  return { flags, logger, workDir, inputDir, outputDir };
}

async function runWithExitCodes(fn, flags) {
  try {
    const ctx = await fn();
    process.exit(classifyResult(ctx, flags?.exitCodes));
  } catch (err) {
    console.error(err.stack || err.message || err);
    const classified = classifyError(err, flags?.exitCodes);
    process.exit(classified.exitCode);
  }
}

const program = new Command();

program
  .name('landing-processor')
  .description('Docker-based processor for SpyOwl landings')
  .version(readPkgVersion())
  .option('--work-dir <path>', 'parent directory holding input/ and output/ (default: /app or $PWD)')
  .option('--input <path>',   'input folder with the SpyOwl .zip or unpacked landing (default: <work-dir>/input)')
  .option('--output <path>',  'output folder for the processed landing + README.md report (default: <work-dir>/output)')
  .addOption(
    new Option('--mode <name>', 'single entrypoint execution mode')
      .choices(['process-spyowl', 'clean', 'inject', 'macros', 'minify', 'doctor', 'lighthouse-only'])
      .default('process-spyowl'),
  )
  .option('--config <path>', 'path to a JSON with full-config override')
  .option('--blacklist <path>', 'path to blacklist.json')
  .option('--our-scripts <path>', 'path to our-scripts.html')
  .option('--macros <path>', 'path to macros.conf')
  .addOption(
    new Option('--inject-position <pos>', 'where to inject our scripts')
      .choices(['head-start', 'head-end', 'body-end'])
      .default('head-end'),
  )
  .option('--dry-run', 'run without writing changes to disk', false)
  .option('--strict-macros', 'fail on unresolved placeholders', false)
  .option('--aggressive-dead-js', 'also remove suspected unused JS > 100 KB', false)
  .option('--project-name <name>', 'override auto-derived project folder name')
  .option('--skip-media', 'skip image → WebP and video → WebM conversion', false)
  .option('--lighthouse', 'run Lighthouse performance reports (opt-in; default off)', false)
  .option('--skip-lighthouse', 'skip Lighthouse performance reports (overrides --lighthouse)', false)
  .option('--allow-no-sandbox-lighthouse', 'allow Chromium launch with --no-sandbox (unsafe)', false)
  .option('--skip-fetch-external', 'do not download external resources', false)
  .option('--skip-css-purge', 'keep all CSS selectors (no PurgeCSS pass)', false)
  .option('--css-safelist <patterns>', 'comma-separated regex patterns PurgeCSS must keep')
  .option('--css-vars-safelist <patterns>', 'comma-separated CSS variables (or /regex/) to keep during PurgeCSS variable cleanup')
  .option('--inject-our-scripts', 'opt-in: inject our-scripts.html template (default: disabled)', false)
  .option('--link-rewrite <path>', 'path to link-rewrite.json (external <a href> → internal anchors)')
  .option(
    '--minify-js',
    'opt-in: terser minify for .js/.mjs (default is comment cleanup only). HTML/CSS keep readable layout; set LANDING_PROCESSOR_MINIFY_JS=1 to enable',
    false,
  )
  .option('--no-strip-html-console-dumps', 'keep inline scripts that print document HTML to console')
  .addOption(
    new Option('--exit-codes <mode>', 'exit code strategy')
      .choices(['legacy', 'standard'])
      .default('legacy'),
  )
  .option('--verbose', 'debug logs', false)
  .option('--quiet', 'only errors', false)
  .option('--no-color', 'disable ANSI colors');

program.action(function () {
  const ctx = buildContext(this);
  const modeHandlers = {
    'process-spyowl': () => runProcessSpyowl(ctx),
    clean: () => runClean(ctx),
    inject: () => runInject(ctx),
    macros: () => runMacros(ctx),
    minify: () => runMinify(ctx),
    doctor: async () => {
      await runDoctor(ctx);
      return { warnings: [] };
    },
    'lighthouse-only': () => runLighthouseOnly(ctx),
  };
  const handler = modeHandlers[ctx.flags.mode];
  return runWithExitCodes(() => handler(), ctx.flags);
});

program.parseAsync(process.argv).catch((err) => {
  console.error(err.stack || err.message || err);
  process.exit(2);
});
