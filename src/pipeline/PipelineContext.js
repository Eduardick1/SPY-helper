import { randomUUID } from 'node:crypto';

/**
 * Shared state carried through the pipeline.
 *
 *   paths    - workDir, landingDir (set by UnpackStep), backupDir
 *   config   - fully merged config object
 *   flags    - parsed CLI flags (dryRun, strictMacros, aggressiveDeadJs, ...)
 *   logger   - createLogger() instance
 *   stats    - mutable bag filled by each step for the final report (`imageMapping`, `imageMappingNameConflicts`, …)
 *   warnings - aggregated warnings (logged; not duplicated in README unless extended later)
 */
export class PipelineContext {
  constructor({ workDir, inputDir, outputDir, config, flags, logger }) {
    this.paths = {
      workDir,
      inputDir,
      outputDir,
      projectName: null,
      landingDir: null,
      backupDir: null,
    };
    this.config = config;
    this.flags = flags || {};
    this.logger = logger;
    this.stats = {
      runId: randomUUID(),
      startedAt: new Date().toISOString(),
      timings: {},
      unpack: null,
      clean: null,
      inject: null,
      macros: null,
      minify: null,
      finalize: null,
    };
    this.warnings = [];
    this.errors = [];
  }

  addWarning(step, message) {
    this.warnings.push({ step, message });
    if (this.logger) this.logger.warn(`[${step}] ${message}`);
  }

  addError(step, message, details = null) {
    this.errors.push({ step, message, details });
    if (this.logger) this.logger.error(`[${step}] ${message}`);
  }
}
