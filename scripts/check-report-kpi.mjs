#!/usr/bin/env node
/**
 * Exits 1 if README.md trailer has kpi.pass === false (Lighthouse KPI thresholds not met).
 * Payload is appended by finalize as: <!-- spyowl-report:v1:<base64(JSON)> -->
 * Usage: node scripts/check-report-kpi.mjs [path/to/README.md]
 * Default path: output/README.md (relative to cwd).
 */
import fs from 'node:fs';
import path from 'node:path';

const readmePath = path.resolve(process.argv[2] || path.join('output', 'README.md'));
let raw;
try {
  raw = fs.readFileSync(readmePath, 'utf8');
} catch (err) {
  console.error(`check-report-kpi: cannot read ${readmePath}: ${err.message}`);
  process.exit(1);
}

const prefix = '<!-- spyowl-report:v1:';
const idx = raw.lastIndexOf(prefix);
if (idx === -1) {
  console.error(`check-report-kpi: no ${prefix.trim()} trailer in ${readmePath}`);
  process.exit(1);
}
const after = raw.slice(idx + prefix.length);
const end = after.indexOf('-->');
if (end === -1) {
  console.error(`check-report-kpi: malformed spyowl-report comment in ${readmePath}`);
  process.exit(1);
}
const b64 = after.slice(0, end).trim();
let data;
try {
  const json = Buffer.from(b64, 'base64').toString('utf8');
  data = JSON.parse(json);
} catch (err) {
  console.error(`check-report-kpi: invalid payload in ${readmePath}: ${err.message}`);
  process.exit(1);
}

if (data.kpi && data.kpi.pass === false) {
  const th = data.kpi.thresholds || {};
  console.error(
    `check-report-kpi: KPI failed (${readmePath}). ` + `pass=false thresholds=${JSON.stringify(th)}`,
  );
  process.exit(1);
}

process.exit(0);
