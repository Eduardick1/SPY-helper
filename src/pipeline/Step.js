/**
 * Base interface for pipeline steps.
 *
 * Subclasses override `run(ctx)` and optionally `rollback(ctx)`.
 * `order` controls execution sequence (lower runs first).
 * `isEnabled(ctx)` lets a step opt out based on flags/config.
 */
export class Step {
  get name() {
    return 'step';
  }

  get order() {
    return 0;
  }

  async isEnabled(/* ctx */) {
    return true;
  }

  async run(/* ctx */) {
    throw new Error(`Step "${this.name}" does not implement run()`);
  }

  async rollback(/* ctx */) {
    // optional
  }
}
