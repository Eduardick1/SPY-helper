import { Pipeline } from '../pipeline/Pipeline.js';
import { PipelineContext } from '../pipeline/PipelineContext.js';
import { UnpackStep } from '../steps/01-unpack.js';
import { LighthouseStep } from '../steps/07-lighthouse.js';
import { FinalizeStep } from '../steps/08-finalize.js';
import { loadConfig } from '../config/loader.js';

/**
 * Minimal pipeline: unpack input → Lighthouse on `landingDir` → README report.
 * Forces Lighthouse on regardless of default CLI opt-in (see `LighthouseStep.isEnabled`).
 */
export async function runLighthouseOnly({ workDir, inputDir, outputDir, flags, logger }) {
  const config = await loadConfig({ flags });
  const mergedFlags = {
    ...flags,
    lighthouse: true,
    skipLighthouse: false,
  };
  const ctx = new PipelineContext({ workDir, inputDir, outputDir, config, flags: mergedFlags, logger });
  const pipeline = new Pipeline([
    new UnpackStep(),
    new LighthouseStep(),
    new FinalizeStep(),
  ]);
  await pipeline.run(ctx);
  return ctx;
}
