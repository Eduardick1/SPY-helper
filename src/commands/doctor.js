import fs from 'node:fs/promises';
import path from 'node:path';
import { loadConfig, DEFAULTS_DIR } from '../config/loader.js';
import { exists } from '../utils/fs-ext.js';

export async function runDoctor({ workDir, inputDir, outputDir, flags, logger }) {
  logger.info(`landing-processor doctor`);
  logger.raw('');
  logger.raw(`Node:            ${process.version}`);
  logger.raw(`Platform:        ${process.platform} ${process.arch}`);
  logger.raw(`Work dir:        ${workDir}`);
  logger.raw(`Input dir:       ${inputDir}`);
  logger.raw(`Output dir:      ${outputDir}`);
  logger.raw(`Config dir (env): ${process.env.LANDING_PROCESSOR_CONFIG_DIR || '(unset)'}`);
  logger.raw(`Defaults dir:    ${DEFAULTS_DIR}`);
  logger.raw('');

  const checks = [
    { label: 'Input dir exists', ok: await exists(inputDir) },
    { label: 'Output dir writable', ok: await canWrite(outputDir) },
    { label: 'Defaults/blacklist.json', ok: await exists(path.join(DEFAULTS_DIR, 'blacklist.json')) },
    { label: 'Defaults/our-scripts.html', ok: await exists(path.join(DEFAULTS_DIR, 'our-scripts.html')) },
    { label: 'Defaults/macros.conf', ok: await exists(path.join(DEFAULTS_DIR, 'macros.conf')) },
  ];
  for (const c of checks) {
    logger.raw(`  ${c.ok ? '✔' : '✖'} ${c.label}`);
  }
  logger.raw('');

  if (await exists(inputDir)) {
    const entries = await fs.readdir(inputDir, { withFileTypes: true });
    const files = entries.filter(e => e.isFile());
    const dirs = entries.filter(e => e.isDirectory());
    const zips = files.filter(e => e.name.toLowerCase().endsWith('.zip'));
    logger.raw(`Input contents: ${files.length} file(s), ${dirs.length} dir(s), ${zips.length} zip(s)`);
  }

  try {
    const config = await loadConfig({ flags });
    logger.raw(`Resolved config:`);
    logger.raw(`  externalDomains: ${config.blacklist.externalDomains?.length || 0} entries`);
    logger.raw(`  inlinePatterns:  ${config.blacklist.inlinePatterns?.length || 0} entries`);
    logger.raw(`  commentPatterns: ${config.blacklist.commentPatterns?.length || 0} entries`);
    logger.raw(`  macros:          ${Object.keys(config.macros).length} keys`);
    logger.raw(`  our-scripts:     ${(config.ourScripts || '').length} bytes`);
    logger.raw(`  injectPosition:  ${config.injectPosition}`);
    logger.success('config loaded successfully');
  } catch (err) {
    logger.error(`config failed to load: ${err.message}`);
    throw err;
  }
}

async function canWrite(dir) {
  try {
    const fsMod = await import('node:fs/promises');
    await fsMod.mkdir(dir, { recursive: true });
    const probe = path.join(dir, `.lp-probe-${Date.now()}`);
    await fsMod.writeFile(probe, 'x');
    await fsMod.unlink(probe);
    return true;
  } catch {
    return false;
  }
}
