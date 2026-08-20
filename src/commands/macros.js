import { Pipeline } from '../pipeline/Pipeline.js';
import { PipelineContext } from '../pipeline/PipelineContext.js';
import { UnpackStep } from '../steps/01-unpack.js';
import { MacrosStep } from '../steps/04-macros.js';
import { FinalizeStep } from '../steps/08-finalize.js';
import { loadConfig } from '../config/loader.js';

export async function runMacros({ workDir, inputDir, outputDir, flags, logger }) {
  const config = await loadConfig({ flags });
  const ctx = new PipelineContext({ workDir, inputDir, outputDir, config, flags, logger });
  const pipeline = new Pipeline([new UnpackStep(), new MacrosStep(), new FinalizeStep()]);
  await pipeline.run(ctx);
  return ctx;
}
