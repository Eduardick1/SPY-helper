import { Pipeline } from '../pipeline/Pipeline.js';
import { PipelineContext } from '../pipeline/PipelineContext.js';
import { UnpackStep } from '../steps/01-unpack.js';
import { BackupOriginalStep } from '../steps/015-backup-original.js';
import { RenameToIndexStep } from '../steps/017-rename-to-index.js';
import { CleanStep } from '../steps/02-clean.js';
import { FetchExternalStep } from '../steps/025-fetch-external.js';
import { InternalizeLinksStep } from '../steps/027-internalize-links.js';
import { StripPhoneLibStep } from '../steps/028-strip-phone-lib.js';
import { InjectStep } from '../steps/03-inject.js';
import { NormalizeStep } from '../steps/035-normalize.js';
import { MacrosStep } from '../steps/04-macros.js';
import { ExtractInlineStep } from '../steps/045-extract-inline.js';
import { FixBrokenRefsStep } from '../steps/047-fix-broken-refs.js';
import { HtmlImageAttrsStep } from '../steps/049-html-image-attrs.js';
import { MediaStep } from '../steps/05-media.js';
import { ResponsiveSrcsetStep } from '../steps/051-responsive-srcset.js';
import { UpdateImageReferencesStep } from '../steps/052-update-image-references.js';
import { CssCleanFontsStep } from '../steps/053-css-clean-fonts.js';
import { ExtractDataUrlsStep } from '../steps/054-extract-data-urls.js';
import { CssConsolidateStep } from '../steps/055-css-consolidate.js';
import { MinifyStep } from '../steps/06-minify.js';
import { ResourceHintsStep } from '../steps/067-resource-hints.js';
import { PruneStep } from '../steps/065-prune.js';
import { LighthouseStep } from '../steps/07-lighthouse.js';
import { FinalizeStep } from '../steps/08-finalize.js';
import { loadConfig } from '../config/loader.js';

/**
 * Landing pipeline: order matters — e.g. `049-html-image-attrs` runs before `media` / `051-picture-to-img`
 * (sets loading/fetchpriority/decoding; preserves existing `width`/`height`), and before `067-resource-hints`
 * (LCP preload is injected after picture unwrap / minify).
 */
export async function runProcessSpyowl({ workDir, inputDir, outputDir, flags, logger }) {
  const config = await loadConfig({ flags });
  const ctx = new PipelineContext({ workDir, inputDir, outputDir, config, flags, logger });
  const pipeline = new Pipeline([
    new UnpackStep(),
    new BackupOriginalStep(),
    new RenameToIndexStep(),
    new CleanStep(),
    new FetchExternalStep(),
    new InternalizeLinksStep(),
    new StripPhoneLibStep(),
    new InjectStep(),
    new NormalizeStep(),
    new MacrosStep(),
    new ExtractInlineStep(),
    new FixBrokenRefsStep(),
    new HtmlImageAttrsStep(),
    new MediaStep(),
    new ResponsiveSrcsetStep(),
    new UpdateImageReferencesStep(),
    new CssCleanFontsStep(),
    new ExtractDataUrlsStep(),
    new CssConsolidateStep(),
    new MinifyStep(),
    new ResourceHintsStep(),
    new PruneStep(),
    new LighthouseStep(),
    new FinalizeStep(),
  ]);
  await pipeline.run(ctx);
  return ctx;
}
