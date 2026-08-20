import { EXIT_CODES } from './constants.js';

export function classifyErrorMessage(message) {
  const msg = String(message || '').toLowerCase();

  if (msg.includes('blocked private') || msg.includes('blocked host') || msg.includes('blocked protocol')) {
    return { taxonomy: 'security', code: 'E_SECURITY_POLICY', exitCode: EXIT_CODES.SECURITY };
  }
  if (msg.includes('zip exceeds') || msg.includes('no zip and no html') || msg.includes('input path is not a directory')) {
    return { taxonomy: 'input', code: 'E_INPUT_INVALID', exitCode: EXIT_CODES.INPUT };
  }
  if (msg.includes('config') || msg.includes('json') && msg.includes('parse')) {
    return { taxonomy: 'config', code: 'E_CONFIG_INVALID', exitCode: EXIT_CODES.CONFIG };
  }
  if (msg.includes('chromium') || msg.includes('ffmpeg') || msg.includes('sharp') || msg.includes('not installed')) {
    return { taxonomy: 'dependency', code: 'E_DEPENDENCY_MISSING', exitCode: EXIT_CODES.DEPENDENCY };
  }
  return { taxonomy: 'pipeline', code: 'E_PIPELINE', exitCode: EXIT_CODES.PIPELINE };
}
