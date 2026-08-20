/**
 * Sequential pipeline orchestrator.
 * - Sorts steps by `order`.
 * - Skips disabled steps.
 * - Times every step into ctx.stats.timings[stepName].
 * - Honors ctx.flags.dryRun (steps decide internally what to skip).
 * - Fatal errors bubble up after running optional rollback() on the failing step.
 */
export class Pipeline {
  constructor(steps = []) {
    this.steps = [...steps].sort((a, b) => a.order - b.order);
  }

  add(step) {
    this.steps.push(step);
    this.steps.sort((a, b) => a.order - b.order);
    return this;
  }

  async run(ctx) {
    const { logger } = ctx;
    for (const step of this.steps) {
      const enabled = await step.isEnabled(ctx);
      if (!enabled) {
        logger?.debug(`Skipping disabled step: ${step.name}`);
        continue;
      }
      const label = step.name;
      const startedAt = Date.now();
      logger?.debug(`→ ${label}`);
      try {
        await step.run(ctx);
        const elapsed = Date.now() - startedAt;
        ctx.stats.timings[label] = elapsed;
        logger?.debug(`${label} done in ${elapsed} ms`);
      } catch (err) {
        const elapsed = Date.now() - startedAt;
        ctx.stats.timings[label] = elapsed;
        const message = `${label} failed after ${elapsed} ms: ${err.message}`;
        logger?.error(message);
        ctx.addError?.(label, message, {
          name: err.name,
          stack: err.stack || null,
        });
        try {
          await step.rollback(ctx);
        } catch (rbErr) {
          logger?.error(`Rollback of ${label} also failed: ${rbErr.message}`);
        }
        const isCritical = step?.isCritical === true || label === 'unpack' || label === 'finalize';
        if (isCritical) {
          throw err;
        }
        ctx.addWarning?.(label, `Шаг завершился с ошибкой и был пропущен: ${err.message}`);
      }
    }
  }
}
