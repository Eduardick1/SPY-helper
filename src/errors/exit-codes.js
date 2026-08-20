import { classifyErrorMessage } from './message-classifier.js';
import { EXIT_CODES } from './constants.js';

export function classifyResult(ctx, mode = 'legacy') {
  const warningCount = ctx?.warnings?.length || 0;
  if (mode !== 'standard') {
    return warningCount > 0 ? EXIT_CODES.WARNING : EXIT_CODES.OK;
  }
  return warningCount > 0 ? EXIT_CODES.WARNING : EXIT_CODES.OK;
}

export function classifyError(err, mode = 'legacy') {
  if (mode !== 'standard') {
    return { taxonomy: 'fatal', code: 'E_FATAL', exitCode: EXIT_CODES.FATAL };
  }

  if (err?.exitCode && Number.isInteger(err.exitCode)) {
    return {
      taxonomy: err.taxonomy || 'pipeline',
      code: err.code || 'E_PIPELINE',
      exitCode: err.exitCode,
    };
  }

  const inferred = classifyErrorMessage(err?.message || '');
  return inferred;
}
