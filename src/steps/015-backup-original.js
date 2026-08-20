import path from 'node:path';
import { Step } from '../pipeline/Step.js';
import { copyDir, ensureDir, exists, relPath } from '../utils/fs-ext.js';

/**
 * Produces a byte-for-byte snapshot of the landing folder BEFORE any step
 * modifies it. Lives next to the processed landing, named `Original_<name>`.
 * Excluded from the copy: nothing (we want a full snapshot of the fresh
 * unpack / copy produced by UnpackStep).
 */
export class BackupOriginalStep extends Step {
  get name() { return 'backup-original'; }
  get order() { return 15; }

  async run(ctx) {
    const { landingDir, outputDir, projectName } = ctx.paths;
    const { logger, flags } = ctx;
    if (!landingDir) throw new Error('BackupOriginalStep: landingDir is not set');
    if (!projectName) throw new Error('BackupOriginalStep: projectName is not set');

    const backupDir = path.join(outputDir, `Original_${projectName}`);
    ctx.paths.backupDir = backupDir;

    if (flags.dryRun) {
      logger.info(`[dry-run] would snapshot ${landingDir} -> ${path.basename(backupDir)}/`);
      ctx.stats.backup = {
        path: relPath(outputDir, backupDir),
        created: false,
        dryRun: true,
      };
      return;
    }

    const already = await exists(backupDir);
    await ensureDir(backupDir);
    await copyDir(landingDir, backupDir);
    ctx.stats.backup = {
      path: relPath(outputDir, backupDir),
      created: !already,
    };
    logger.info(`Original snapshot -> ${path.basename(backupDir)}/`);
  }
}
