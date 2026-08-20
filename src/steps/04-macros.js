import { Step } from '../pipeline/Step.js';
import { transformTextFiles } from '../utils/html-walker.js';

const MACRO_RE = /\{([A-Z0-9_]+)\}/g;

export class MacrosStep extends Step {
  get name() { return 'macros'; }
  get order() { return 40; }

  async run(ctx) {
    const { landingDir } = ctx.paths;
    const { logger, flags, config } = ctx;
    if (!landingDir) throw new Error('MacrosStep: landingDir is not set');

    const macros = config.macros || {};
    const resolvedCount = {};
    const unresolvedCount = {};
    let filesTouched = 0;
    let replacementsTotal = 0;

    const results = await transformTextFiles(
      landingDir,
      ['.html', '.htm', '.css', '.js', '.mjs'],
      (content) => {
        let changed = false;
        let replacements = 0;
        const next = content.replace(MACRO_RE, (match, key) => {
          if (key in macros) {
            // Only count as replacement if value actually changes the text
            // (keeps {SUB1}={sub1} pass-through from inflating numbers).
            const value = macros[key];
            if (value !== match) changed = true;
            replacements++;
            resolvedCount[key] = (resolvedCount[key] || 0) + 1;
            return value;
          }
          unresolvedCount[key] = (unresolvedCount[key] || 0) + 1;
          return match;
        });
        if (changed) replacementsTotal += replacements;
        return { content: next, changed: !flags.dryRun && changed };
      },
    );

    filesTouched = results.filter(r => r.changed).length;

    const unresolvedKeys = Object.keys(unresolvedCount);
    if (unresolvedKeys.length) {
      for (const key of unresolvedKeys) {
        ctx.addWarning('macros', `Unresolved placeholder {${key}} (seen ${unresolvedCount[key]} time(s))`);
      }
      if (flags.strictMacros) {
        throw new Error(`Macros unresolved (strict): ${unresolvedKeys.join(', ')}`);
      }
    }

    ctx.stats.macros = {
      resolved: resolvedCount,
      unresolved: unresolvedCount,
      filesTouched,
      totalReplacements: replacementsTotal,
    };
    logger.info(
      `Macros: ${replacementsTotal} replacement(s) across ${filesTouched} file(s), ` +
      `${unresolvedKeys.length} unresolved key(s)`,
    );
  }
}
