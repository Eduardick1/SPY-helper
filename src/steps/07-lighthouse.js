import fsSync from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { throttling as lhThrottling } from 'lighthouse/core/config/constants.js';
import { Step } from '../pipeline/Step.js';
import {
  atomicWriteFile,
  ensureDir,
  isWithinRoot,
} from '../utils/fs-ext.js';

const GZIP_EXTS = new Set(['.css', '.js', '.mjs', '.html', '.htm', '.svg', '.json']);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.txt': 'text/plain; charset=utf-8',
};

function createStaticServer(root, { gzip = false } = {}) {
  return http.createServer((req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      let pathname = decodeURIComponent(url.pathname);
      if (pathname.endsWith('/')) pathname += 'index.html';
      const target = path.join(root, pathname);
      const rooted = path.resolve(target);
      if (!isWithinRoot(root, rooted)) {
        res.writeHead(403).end('forbidden'); return;
      }
      fsSync.stat(rooted, (err, stat) => {
        if (err || !stat.isFile()) {
          res.writeHead(404).end('not found'); return;
        }
        const ext = path.extname(rooted).toLowerCase();
        const accept = String(req.headers['accept-encoding'] || '');
        const wantsGzip = gzip && accept.includes('gzip') && GZIP_EXTS.has(ext);
        if (wantsGzip) {
          res.writeHead(200, {
            'Content-Type': MIME[ext] || 'application/octet-stream',
            'Content-Encoding': 'gzip',
            Vary: 'Accept-Encoding',
          });
          const raw = fsSync.createReadStream(rooted);
          const gz = zlib.createGzip();
          raw.on('error', () => {
            try { res.destroy(); } catch { /* ignore */ }
          });
          gz.on('error', () => {
            try { res.destroy(); } catch { /* ignore */ }
          });
          raw.pipe(gz).pipe(res);
          return;
        }
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
        fsSync.createReadStream(rooted).pipe(res);
      });
    } catch (err) {
      res.writeHead(500).end(err.message);
    }
  });
}

function buildChromeFlags(flags) {
  const chromeFlags = [
    '--headless=new',
    '--disable-gpu',
    '--disable-dev-shm-usage',
  ];
  if (flags.allowNoSandboxLighthouse) {
    chromeFlags.push('--no-sandbox');
  }
  return chromeFlags;
}

function shouldRetryWithoutSandbox(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  return (
    msg.includes('no usable sandbox') ||
    msg.includes('failed to move to new namespace') ||
    msg.includes('operation not permitted') ||
    msg.includes('econnrefused')
  );
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve(port);
    });
  });
}

function close(server) {
  return new Promise(resolve => server.close(() => resolve()));
}

async function loadLighthouse() {
  try {
    const mod = await import('lighthouse');
    return mod.default || mod;
  } catch {
    return null;
  }
}

async function loadChromeLauncher() {
  try {
    const mod = await import('chrome-launcher');
    return mod.default || mod;
  } catch {
    return null;
  }
}

function timestampForFilename(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/**
 * `LANDING_PROCESSOR_LIGHTHOUSE_THROTTLING`:
 *   `default` — omit explicit `throttling` (Lighthouse merges run defaults).
 *   `mobile` — pin simulated throttling to LH presets: mobileSlow4G (mobile run), desktopDense4G (desktop run).
 */
export function resolveExplicitThrottling(formFactor, mode) {
  const m = String(mode || 'default').trim().toLowerCase();
  if (m !== 'mobile') return undefined;
  return formFactor === 'mobile' ? lhThrottling.mobileSlow4G : lhThrottling.desktopDense4G;
}

function extractMetrics(lhr) {
  const cat = lhr?.categories?.performance;
  const audits = lhr?.audits || {};
  const pick = (id) => {
    const a = audits[id] || {};
    return { value: a.numericValue, display: a.displayValue, score: a.score };
  };
  return {
    performanceScore: cat ? Math.round((cat.score || 0) * 100) : null,
    fcp: pick('first-contentful-paint'),
    lcp: pick('largest-contentful-paint'),
    tbt: pick('total-blocking-time'),
    cls: pick('cumulative-layout-shift'),
    speedIndex: pick('speed-index'),
    tti: pick('interactive'),
  };
}

function renderMd({ projectName, formFactor, url, ts, metrics }) {
  const fmt = (m) => m?.display ?? (m?.value != null ? String(m.value) : 'n/a');
  return [
    `# Lighthouse — ${projectName} (${formFactor})`,
    '',
    `- Timestamp: \`${ts}\``,
    `- URL: \`${url}\``,
    `- Performance score: **${metrics.performanceScore ?? 'n/a'}**`,
    '',
    '| Metric | Value |',
    '|---|---|',
    `| First Contentful Paint | ${fmt(metrics.fcp)} |`,
    `| Largest Contentful Paint | ${fmt(metrics.lcp)} |`,
    `| Total Blocking Time | ${fmt(metrics.tbt)} |`,
    `| Cumulative Layout Shift | ${fmt(metrics.cls)} |`,
    `| Speed Index | ${fmt(metrics.speedIndex)} |`,
    `| Time to Interactive | ${fmt(metrics.tti)} |`,
    '',
  ].join('\n');
}

export class LighthouseStep extends Step {
  get name() { return 'lighthouse'; }
  get order() { return 70; }

  async isEnabled(ctx) {
    return Boolean(ctx.flags.lighthouse) && !ctx.flags.skipLighthouse;
  }

  async run(ctx) {
    const { landingDir, outputDir, projectName } = ctx.paths;
    const { logger, flags } = ctx;
    if (!landingDir) throw new Error('LighthouseStep: landingDir is not set');
    if (!projectName) throw new Error('LighthouseStep: projectName is not set');

    const reportDir = path.join(outputDir, 'speed_test');
    await ensureDir(reportDir);

    ctx.stats.lighthouse = { reports: [], skipped: false };

    if (flags.dryRun) {
      ctx.stats.lighthouse.skipped = 'dry-run';
      logger.info(`[dry-run] skipping lighthouse`);
      return;
    }

    const lighthouse = await loadLighthouse();
    const chromeLauncher = await loadChromeLauncher();
    if (!lighthouse || !chromeLauncher) {
      ctx.addWarning('lighthouse', 'lighthouse / chrome-launcher not installed — skipping performance tests');
      ctx.stats.lighthouse.skipped = 'deps-missing';
      return;
    }

    const throttleMode = (process.env.LANDING_PROCESSOR_LIGHTHOUSE_THROTTLING || 'default')
      .trim()
      .toLowerCase();
    const gzipStatic =
      process.env.LANDING_PROCESSOR_LIGHTHOUSE_GZIP === '1' ||
      process.env.LANDING_PROCESSOR_LIGHTHOUSE_GZIP === 'true';

    const server = createStaticServer(landingDir, { gzip: gzipStatic });
    let port;
    try {
      port = await listen(server);
    } catch (err) {
      ctx.addWarning('lighthouse', `Could not start local server: ${err.message}`);
      ctx.stats.lighthouse.skipped = 'server-error';
      return;
    }

    let chrome;
    try {
      const baseChromePath = process.env.PUPPETEER_EXECUTABLE_PATH || process.env.CHROME_PATH || undefined;
      if (flags.allowNoSandboxLighthouse) {
        ctx.addWarning('lighthouse', 'Running Chromium with --no-sandbox (explicitly enabled)');
      }
      try {
        chrome = await chromeLauncher.launch({
          chromeFlags: buildChromeFlags(flags),
          chromePath: baseChromePath,
        });
      } catch (err) {
        if (flags.allowNoSandboxLighthouse) {
          throw err;
        }
        // In some container runtimes Chromium sandbox is unavailable. Retry
        // once with --no-sandbox so Lighthouse can still run.
        const reason = shouldRetryWithoutSandbox(err) ? 'Chromium sandbox unavailable' : 'Chromium launch failed';
        ctx.addWarning('lighthouse', `${reason}, retrying with --no-sandbox`);
        chrome = await chromeLauncher.launch({
          chromeFlags: buildChromeFlags({ ...flags, allowNoSandboxLighthouse: true }),
          chromePath: baseChromePath,
        });
      }
    } catch (err) {
      ctx.addWarning('lighthouse', `Chromium not launchable: ${err.message}`);
      ctx.stats.lighthouse.skipped = 'chrome-error';
      await close(server);
      return;
    }

    const url = `http://127.0.0.1:${port}/`;
    const ts = timestampForFilename();
    const runs = [
      { formFactor: 'mobile', suffix: 'mobile' },
      { formFactor: 'desktop', suffix: 'desktop' },
    ];

    try {
      for (const { formFactor, suffix } of runs) {
        const opts = {
          port: chrome.port,
          output: ['html', 'json'],
          logLevel: 'error',
          formFactor,
          screenEmulation: formFactor === 'mobile'
            ? { mobile: true, width: 360, height: 640, deviceScaleFactor: 2, disabled: false }
            : { mobile: false, width: 1350, height: 940, deviceScaleFactor: 1, disabled: false },
          onlyCategories: ['performance'],
        };
        const explicitThrottle = resolveExplicitThrottling(formFactor, throttleMode);
        if (explicitThrottle) opts.throttling = explicitThrottle;
        let result;
        try {
          result = await lighthouse(url, opts);
        } catch (err) {
          ctx.addWarning('lighthouse', `${formFactor} run failed: ${err.message}`);
          continue;
        }
        const htmlReport = Array.isArray(result.report) ? result.report[0] : result.report;
        const metrics = extractMetrics(result.lhr);
        const baseName = `${projectName}_${ts}_${suffix}`;
        const htmlPath = path.join(reportDir, `${baseName}.html`);
        const mdPath = path.join(reportDir, `${baseName}.md`);
        await atomicWriteFile(htmlPath, htmlReport);
        await atomicWriteFile(mdPath, renderMd({
          projectName,
          formFactor,
          url,
          ts,
          metrics,
        }));
        ctx.stats.lighthouse.reports.push({
          formFactor,
          htmlRel: path.relative(outputDir, htmlPath).split(path.sep).join('/'),
          mdRel: path.relative(outputDir, mdPath).split(path.sep).join('/'),
          metrics,
        });
      }
    } finally {
      try { await chrome.kill(); } catch { /* ignore */ }
      await close(server);
    }

    logger.info(`Lighthouse: ${ctx.stats.lighthouse.reports.length} report(s) in speed_test/`);
  }
}

export const __test__ = {
  timestampForFilename,
  renderMd,
  extractMetrics,
  buildChromeFlags,
  shouldRetryWithoutSandbox,
  resolveExplicitThrottling,
  createStaticServer,
};
