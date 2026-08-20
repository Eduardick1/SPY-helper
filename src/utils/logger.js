import chalk from 'chalk';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

function resolveLevel(explicit) {
  if (explicit && LEVELS[explicit] !== undefined) return explicit;
  const env = (process.env.LOG_LEVEL || '').toLowerCase();
  if (LEVELS[env] !== undefined) return env;
  return 'info';
}

export function createLogger({ level, noColor } = {}) {
  const resolved = resolveLevel(level);
  const threshold = LEVELS[resolved];
  const colorsDisabled =
    noColor === true ||
    process.env.NO_COLOR === '1' ||
    process.env.NO_COLOR === 'true';

  const paint = (fn, text) => (colorsDisabled ? text : fn(text));

  const log = (lvl, prefix, paintFn, ...args) => {
    if (LEVELS[lvl] < threshold) return;
    const head = paint(paintFn, prefix);
    const stream = lvl === 'error' || lvl === 'warn' ? console.error : console.log;
    stream(head, ...args);
  };

  return {
    level: resolved,
    noColor: colorsDisabled,
    debug: (...a) => log('debug', '·', chalk.gray, ...a),
    info:  (...a) => log('info',  'ℹ', chalk.cyan, ...a),
    success: (...a) => log('info', '✔', chalk.green, ...a),
    warn:  (...a) => log('warn',  '⚠', chalk.yellow, ...a),
    error: (...a) => log('error', '✖', chalk.red, ...a),
    raw: (...a) => {
      if (LEVELS.error < threshold) return;
      console.log(...a);
    },
    chalk,
  };
}
