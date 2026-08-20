import path from 'node:path';
import fs from 'node:fs/promises';
import { Step } from '../pipeline/Step.js';
import { atomicWriteFile, formatBytes } from '../utils/fs-ext.js';
import { classifyResult } from '../errors/exit-codes.js';

/** Machine-readable trailer written to README.md for CI (see scripts/check-report-kpi.mjs). */
export const SPYOWL_REPORT_COMMENT_PREFIX = '<!-- spyowl-report:v1:';

function pct(before, after) {
  if (!before) return '0%';
  const delta = ((before - after) / before) * 100;
  const sign = delta >= 0 ? '-' : '+';
  return `${sign}${Math.abs(delta).toFixed(1)}%`;
}

export function renderSummary(stats) {
  const { minify } = stats;
  if (!minify) return '';
  const rows = [
    ['HTML', minify.html.before, minify.html.after],
    ['CSS', minify.css.before, minify.css.after],
    ['JS', minify.js.before, minify.js.after],
  ];
  const totalB = rows.reduce((s, r) => s + r[1], 0);
  const totalA = rows.reduce((s, r) => s + r[2], 0);
  const lines = [
    '| Тип   | До       | После    | Изм.     |',
    '|-------|----------|----------|----------|',
    ...rows.map(([name, b, a]) => `| ${name.padEnd(5)} | ${formatBytes(b).padEnd(8)} | ${formatBytes(a).padEnd(8)} | ${pct(b, a).padEnd(8)} |`),
    `| **Total** | **${formatBytes(totalB)}** | **${formatBytes(totalA)}** | **${pct(totalB, totalA)}** |`,
  ];
  return lines.join('\n');
}

function renderLighthouse(stats) {
  if (!stats.lighthouse) return '';
  const l = stats.lighthouse;
  const parts = [];
  parts.push('## Lighthouse');
  parts.push('');
  if (l.skipped) {
    parts.push(`_Пропущено: ${l.skipped}_`);
    return parts.join('\n');
  }
  parts.push(`- Сформировано отчетов: **${l.reports.length}**`);
  if (l.reports.length) {
    parts.push('', '| Форм-фактор | Оценка | FCP | LCP | TBT | CLS | Отчет |');
    parts.push('|---|---|---|---|---|---|---|');
    for (const r of l.reports) {
      const m = r.metrics;
      parts.push(
        `| ${r.formFactor} | ${m.performanceScore ?? 'n/a'} | ${m.fcp?.display ?? '-'} | ` +
          `${m.lcp?.display ?? '-'} | ${m.tbt?.display ?? '-'} | ${m.cls?.display ?? '-'} | ` +
          `[html](${r.htmlRel}) · [md](${r.mdRel}) |`,
      );
    }
  }
  return parts.join('\n');
}

function renderExecutionErrors(ctx) {
  const errs = ctx.errors?.length ? ctx.errors : [];
  const lines = ['## Ошибки выполнения', ''];
  if (!errs.length) {
    lines.push('_Ошибок не было_');
  } else {
    for (const e of errs) {
      lines.push(`- [${e.step}] ${e.message}`);
    }
  }
  return lines.join('\n');
}

function unpackSourceKindLabel(kind) {
  switch (kind) {
    case 'mhtml':
      return 'MHTML';
    case 'zip':
      return 'ZIP';
    case 'dir':
    case 'nested-dir':
      return 'папка';
    default:
      return kind || 'неизвестно';
  }
}

function renderUnpackSource(stats) {
  const u = stats?.unpack;
  if (!u || u.sourceKind == null) return '';
  const kind = unpackSourceKindLabel(u.sourceKind);
  const name = u.sourceName ? ` \`${u.sourceName}\`` : '';
  let line = `**Источник:** ${kind}${name}`;
  const details = [];
  if (u.extractedFiles != null) details.push(`${u.extractedFiles} файлов`);
  if (u.totalBytes != null) details.push(formatBytes(u.totalBytes));
  if (details.length) line += ` (${details.join(', ')})`;
  if (u.dryRun) line += ' _(dry-run)_';
  return line;
}

function renderImageMappingTable(ctx) {
  const im = ctx.stats?.imageMapping;
  if (!im || im.totalProcessed == null) return '';
  const dry = im.dryRun ? ' _(dry-run, файлы не менялись)_' : '';
  const rel = im.mappingRel || '—';
  const conflicts = im.nameConflicts ?? 0;
  const patched = im.refRewrite?.filesTouched ?? '—';
  const jsHits = im.refRewrite?.jsLiteralHits ?? '—';
  const lines = [
    '## Изображения и маппинг',
    dry,
    '',
    '| Показатель | Значение |',
    '|------------|----------|',
    `| Записей в маппинге (обработано растров) | **${im.totalProcessed}** |`,
    `| Конфликты имён (авто‑суффикс 4 hex) | **${conflicts}** |`,
    `| Файл \`image-mapping.json\` | \`${rel}\` |`,
    `| Файлов с обновлёнными ссылками (HTML/CSS/JS) | **${patched}** |`,
    `| Замен в JS (литералы в кавычках) | **${jsHits}** |`,
    '',
  ];
  return lines.filter((l) => l !== '').join('\n');
}

/**
 * Human-readable README body (no machine comment).
 * @param {unknown} _warnings reserved for API compatibility; omitted from README per spec.
 */
export function renderOutputReadme(stats, _warnings, version, ctx) {
  const projectName = ctx?.paths?.projectName || '';
  let summary = `## Сводка\n\n`;
  summary += `**Проект:** ${projectName}\n`;
  summary += `**Время обработки:** ${stats.startedAt}\n`;
  summary += `**Версия процессора:** landing-processor ${version}\n`;
  const unpackLine = renderUnpackSource(stats);
  if (unpackLine) summary += `${unpackLine}\n`;
  const timings = stats.timings || {};
  const timingKeys = Object.keys(timings);
  if (timingKeys.length) {
    const totalMs = timingKeys.reduce((a, k) => a + (timings[k] || 0), 0);
    summary += `\n**Суммарное время пайплайна:** ${totalMs} ms`;
  }
  summary += `\n\n${renderSummary(stats) || '_Нет данных по минификации_'}`;
  const mapBlock = renderImageMappingTable(ctx);
  if (mapBlock) summary += `\n\n${mapBlock}`;

  const blocks = [`# Отчёт\n\n${summary}`];
  const lh = renderLighthouse(stats);
  if (lh) blocks.push(lh);
  blocks.push(renderExecutionErrors(ctx));
  return blocks.join('\n\n---\n\n');
}

export function buildKpi(ctx) {
  const reps = ctx.stats?.lighthouse?.reports || [];
  if (!reps.length) {
    return {
      fcpSeconds: null,
      performanceScore: null,
      thresholds: { fcpLt: 1.8, performanceGte: 85 },
      pass: true,
      source: null,
    };
  }
  const mobile = reps.find(r => r.formFactor === 'mobile') || reps[0] || null;
  const perf = mobile?.metrics?.performanceScore;
  const fcpMs = mobile?.metrics?.fcp?.value;
  const fcpSeconds = typeof fcpMs === 'number' ? fcpMs / 1000 : null;
  const thresholds = { fcpLt: 1.8, performanceGte: 85 };
  const pass =
    perf != null &&
    fcpSeconds != null &&
    perf >= thresholds.performanceGte &&
    fcpSeconds < thresholds.fcpLt;
  return {
    fcpSeconds,
    performanceScore: perf,
    thresholds,
    pass: Boolean(pass),
    source: mobile ? { formFactor: mobile.formFactor, mdRel: mobile.mdRel, htmlRel: mobile.htmlRel } : null,
  };
}

export function computeExitCode(ctx) {
  if (ctx.errors?.length) return 20;
  return classifyResult(ctx, ctx.flags?.exitCodes);
}

export function buildSpyowlReportPayload(ctx) {
  return {
    kpi: buildKpi(ctx),
    exitCode: computeExitCode(ctx),
  };
}

/** Append trailing HTML comment with base64(JSON.stringify({ kpi, exitCode })). */
export function appendSpyowlReportMachineComment(markdownBody, ctx) {
  const payload = buildSpyowlReportPayload(ctx);
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
  return `${markdownBody.trimEnd()}\n\n${SPYOWL_REPORT_COMMENT_PREFIX}${b64} -->\n`;
}

const LEGACY_ARTIFACTS = [
  'report.md',
  'READY.md',
  'READY.json',
  'report.json',
  'status.json',
  'processor.log',
];

async function unlinkSilent(absPath) {
  try {
    await fs.unlink(absPath);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
}

export class FinalizeStep extends Step {
  get name() {
    return 'finalize';
  }
  get order() {
    return 80;
  }

  async run(ctx) {
    const { flags } = ctx;
    const { outputDir, workDir } = ctx.paths;
    const reportDir = outputDir || workDir;

    const version = ctx.config.version || process.env.npm_package_version || '1.0.0';
    const body = renderOutputReadme(ctx.stats, ctx.warnings, version, ctx);
    const md = appendSpyowlReportMachineComment(body, ctx);
    const readmePath = path.join(reportDir, 'README.md');

    if (!flags.dryRun) {
      await atomicWriteFile(readmePath, md);
      for (const name of LEGACY_ARTIFACTS) {
        await unlinkSilent(path.join(reportDir, name));
      }
    }

    ctx.stats.finalize = {
      readmePath,
      warnings: ctx.warnings.length,
      errors: ctx.errors.length,
    };

    printConsoleSummary(ctx);
  }
}

function printConsoleSummary(ctx) {
  const { logger, stats, warnings } = ctx;
  const { chalk } = logger;
  const projectName = ctx.paths.projectName || '';
  const totalMs = Object.values(stats.timings).reduce((a, b) => a + b, 0);
  const warnSuffix = warnings.length
    ? ` (${warnings.length} предупреждени${warnings.length === 1 ? 'е' : 'я'} — см. README.md)`
    : '';
  console.log(`${chalk.green('OK')} ${projectName}: готово за ${totalMs} ms${warnSuffix}`);
}

export const __test__ = {
  buildKpi,
  computeExitCode,
  renderSummary,
  renderUnpackSource,
  renderOutputReadme,
  appendSpyowlReportMachineComment,
  buildSpyowlReportPayload,
};
