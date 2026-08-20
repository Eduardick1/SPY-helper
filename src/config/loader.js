import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exists } from '../utils/fs-ext.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULTS_DIR = path.join(__dirname, 'defaults');

const REGEX_PREFIX = '/regex/';

/**
 * Deep merge helper.
 * - Arrays concatenate with de-duplication by default (strings).
 * - A wrapper object { $replace: [...] } forces full replacement.
 * - Objects merge recursively.
 * - Primitives from `override` win.
 */
export function deepMerge(base, override) {
  if (override === undefined || override === null) return base;
  if (Array.isArray(override) && Array.isArray(base)) {
    const merged = [...base];
    for (const item of override) {
      if (!merged.includes(item)) merged.push(item);
    }
    return merged;
  }
  if (override && typeof override === 'object' && '$replace' in override) {
    return override.$replace;
  }
  if (
    base && typeof base === 'object' && !Array.isArray(base) &&
    override && typeof override === 'object' && !Array.isArray(override)
  ) {
    const out = { ...base };
    for (const key of Object.keys(override)) {
      out[key] = key in base ? deepMerge(base[key], override[key]) : override[key];
    }
    return out;
  }
  return override;
}

async function readJsonIfExists(filePath) {
  if (!(await exists(filePath))) return null;
  const raw = await fs.readFile(filePath, 'utf8');
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in ${filePath}: ${err.message}`);
  }
}

async function readTextIfExists(filePath) {
  if (!(await exists(filePath))) return null;
  return fs.readFile(filePath, 'utf8');
}

/**
 * macros.conf parser — KEY=VALUE, `#` comments, blank lines ignored.
 */
export function parseMacrosConf(text) {
  const out = {};
  if (!text) return out;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) {
      throw new Error(`macros.conf line ${i + 1}: expected KEY=VALUE, got: ${line}`);
    }
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1);
    if (!/^[A-Z0-9_]+$/.test(key)) {
      throw new Error(
        `macros.conf line ${i + 1}: key "${key}" must match /^[A-Z0-9_]+$/`,
      );
    }
    out[key] = value;
  }
  return out;
}

/**
 * Compile blacklist pattern strings.
 *   "fbq("        - substring match
 *   "/regex/ foo" - RegExp (case-insensitive)
 */
export function compilePatterns(patterns) {
  return (patterns || []).map(p => {
    if (typeof p !== 'string') return null;
    if (p.startsWith(REGEX_PREFIX)) {
      const rest = p.slice(REGEX_PREFIX.length).trim();
      try {
        return { kind: 'regex', source: p, test: new RegExp(rest, 'i') };
      } catch (err) {
        throw new Error(`Invalid regex in blacklist pattern "${p}": ${err.message}`);
      }
    }
    return { kind: 'substring', source: p, needle: p };
  }).filter(Boolean);
}

export function matchPattern(text, compiled) {
  if (!text) return false;
  if (compiled.kind === 'regex') return compiled.test.test(text);
  return text.indexOf(compiled.needle) !== -1;
}

/**
 * Merge a single JSON file (`--config`) into the working override object.
 *
 * Precedence (low → high):
 *   bundled defaults → CONFIG_DIR JSON fragments → **this file** → per-field CLI flags / paths.
 *
 * Supported keys: `blacklist`, `htmlImageAttrs`, `ourScripts` (string), `macros` (object),
 * `linkRewrite`, `injectPosition`, `media`, `resourceHints`, `cssPurge` — same shapes as layered overrides.
 * Legacy top-level `cssSafelist` / `cssVariablesSafelist` are also accepted.
 */
export function applyFullConfigJson(override, json) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new Error('--config file must contain a JSON object');
  }
  const OBJECT_KEYS = ['blacklist', 'htmlImageAttrs', 'linkRewrite', 'media', 'resourceHints', 'cssPurge'];
  for (const key of OBJECT_KEYS) {
    if (json[key] === undefined) continue;
    const val = json[key];
    if (typeof val !== 'object' || val === null || Array.isArray(val)) {
      throw new Error(`config key "${key}" must be a plain object`);
    }
    override[key] = deepMerge(override[key] || {}, val);
  }
  if (json.ourScripts !== undefined) {
    if (typeof json.ourScripts !== 'string') {
      throw new Error('config.ourScripts must be a string (HTML fragment)');
    }
    override.ourScripts = json.ourScripts;
  }
  if (json.macros !== undefined) {
    if (typeof json.macros !== 'object' || json.macros === null || Array.isArray(json.macros)) {
      throw new Error('config.macros must be an object');
    }
    override.macros = { ...(override.macros || {}), ...json.macros };
  }
  if (json.injectPosition !== undefined) {
    if (typeof json.injectPosition !== 'string') {
      throw new Error('config.injectPosition must be a string');
    }
    override.injectPosition = json.injectPosition;
  }
  if (json.cssSafelist !== undefined) {
    if (!Array.isArray(json.cssSafelist)) {
      throw new Error('config.cssSafelist must be an array of regex pattern strings');
    }
    override.cssSafelist = deepMerge(override.cssSafelist || [], json.cssSafelist);
  }
  if (json.cssVariablesSafelist !== undefined) {
    if (!Array.isArray(json.cssVariablesSafelist)) {
      throw new Error('config.cssVariablesSafelist must be an array of variable names or /regex/ patterns');
    }
    override.cssVariablesSafelist = deepMerge(
      override.cssVariablesSafelist || [],
      json.cssVariablesSafelist,
    );
  }
}

/**
 * Load the full config with layered overrides:
 *   1. defaults bundled with the image
 *   2. files under /app-config/ (or CONFIG_DIR env)
 *   3. `--config` full JSON (merged after dir fragments, before per-field CLI files)
 *   4. explicit CLI-provided paths (--blacklist, etc.) — highest precedence
 */
export async function loadConfig({ flags = {}, configDir } = {}) {
  const dirs = [];
  if (configDir) dirs.push(configDir);
  else if (process.env.LANDING_PROCESSOR_CONFIG_DIR) dirs.push(process.env.LANDING_PROCESSOR_CONFIG_DIR);
  else dirs.push('/app-config');

  const defaults = {
    blacklist: await readJsonIfExists(path.join(DEFAULTS_DIR, 'blacklist.json')) || {},
    htmlImageAttrs: await readJsonIfExists(path.join(DEFAULTS_DIR, 'html-image-attrs.json')) || {},
    ourScripts: await readTextIfExists(path.join(DEFAULTS_DIR, 'our-scripts.html')) || '',
    macros: parseMacrosConf(
      (await readTextIfExists(path.join(DEFAULTS_DIR, 'macros.conf'))) || '',
    ),
    linkRewrite: await readJsonIfExists(path.join(DEFAULTS_DIR, 'link-rewrite.json')) || {
      defaultAnchor: '#form',
      whitelist: ['mailto:', 'tel:', 'javascript:void(0)', 'javascript:;'],
      keepHostnames: [],
    },
    injectPosition: 'head-end',
    media: await readJsonIfExists(path.join(DEFAULTS_DIR, 'media.json')) || {
      minBytesForWebp: 0,
      smallImageMaxBytes: 10240,
      preferAvif: false,
      responsiveSrcset: false,
    },
    resourceHints: await readJsonIfExists(path.join(DEFAULTS_DIR, 'resource-hints.json')) || {
      preconnectOrigins: [],
      lcpPreload: { enabled: false, maxImages: 1 },
    },
    cssPurge: await readJsonIfExists(path.join(DEFAULTS_DIR, 'css-purge.json')) || {
      cssSafelist: [],
      cssVariablesSafelist: [],
    },
  };

  // Workspace overrides
  let override = {};
  for (const dir of dirs) {
    const bl = await readJsonIfExists(path.join(dir, 'blacklist.json'));
    if (bl) override.blacklist = deepMerge(override.blacklist || {}, bl);
    const os = await readTextIfExists(path.join(dir, 'our-scripts.html'));
    if (os) override.ourScripts = os;
    const mc = await readTextIfExists(path.join(dir, 'macros.conf'));
    if (mc) override.macros = { ...(override.macros || {}), ...parseMacrosConf(mc) };
    const lr = await readJsonIfExists(path.join(dir, 'link-rewrite.json'));
    if (lr) override.linkRewrite = deepMerge(override.linkRewrite || {}, lr);
    const hi = await readJsonIfExists(path.join(dir, 'html-image-attrs.json'));
    if (hi) override.htmlImageAttrs = deepMerge(override.htmlImageAttrs || {}, hi);
    const rh = await readJsonIfExists(path.join(dir, 'resource-hints.json'));
    if (rh) override.resourceHints = deepMerge(override.resourceHints || {}, rh);
    const md = await readJsonIfExists(path.join(dir, 'media.json'));
    if (md) override.media = deepMerge(override.media || {}, md);
    const cp = await readJsonIfExists(path.join(dir, 'css-purge.json'));
    if (cp) override.cssPurge = deepMerge(override.cssPurge || {}, cp);
  }

  if (flags.config) {
    const resolved = path.resolve(flags.config);
    const full = await readJsonIfExists(resolved);
    if (full === null) throw new Error(`config file not found: ${resolved}`);
    applyFullConfigJson(override, full);
  }

  // CLI flags — highest precedence
  if (flags.blacklist) {
    const bl = await readJsonIfExists(flags.blacklist);
    if (!bl) throw new Error(`blacklist file not found: ${flags.blacklist}`);
    override.blacklist = deepMerge(override.blacklist || {}, bl);
  }
  if (flags.ourScripts) {
    const os = await readTextIfExists(flags.ourScripts);
    if (os === null) throw new Error(`our-scripts file not found: ${flags.ourScripts}`);
    override.ourScripts = os;
  }
  if (flags.macros) {
    const mc = await readTextIfExists(flags.macros);
    if (mc === null) throw new Error(`macros file not found: ${flags.macros}`);
    override.macros = { ...(override.macros || {}), ...parseMacrosConf(mc) };
  }
  if (flags.injectPosition) override.injectPosition = flags.injectPosition;
  if (flags.linkRewrite) {
    const lr = await readJsonIfExists(flags.linkRewrite);
    if (!lr) throw new Error(`link-rewrite file not found: ${flags.linkRewrite}`);
    override.linkRewrite = deepMerge(override.linkRewrite || {}, lr);
  }

  const merged = {
    blacklist: deepMerge(defaults.blacklist, override.blacklist),
    htmlImageAttrs: deepMerge(defaults.htmlImageAttrs, override.htmlImageAttrs || {}),
    ourScripts: override.ourScripts ?? defaults.ourScripts,
    macros: { ...defaults.macros, ...(override.macros || {}) },
    linkRewrite: deepMerge(defaults.linkRewrite, override.linkRewrite),
    injectPosition: override.injectPosition || defaults.injectPosition,
    media: deepMerge(defaults.media, override.media || {}),
    resourceHints: deepMerge(defaults.resourceHints, override.resourceHints || {}),
    cssPurge: deepMerge(defaults.cssPurge, override.cssPurge || {}),
    // Legacy top-level aliases for compatibility with existing configs/custom integrations.
    cssSafelist: deepMerge(defaults.cssPurge.cssSafelist, override.cssSafelist || []),
    cssVariablesSafelist: deepMerge(
      defaults.cssPurge.cssVariablesSafelist,
      override.cssVariablesSafelist || [],
    ),
  };

  // Pre-compile pattern arrays for speed
  merged.blacklist.compiledInlinePatterns = compilePatterns(merged.blacklist.inlinePatterns);
  merged.blacklist.compiledCommentPatterns = compilePatterns(merged.blacklist.commentPatterns);
  merged.blacklist.compiledHtmlDumpPatterns = compilePatterns(merged.blacklist.htmlDumpPatterns);
  merged.blacklist.compiledAllowExternalScriptSrcPatterns = compilePatterns(
    merged.blacklist.allowExternalScriptSrcPatterns,
  );

  return merged;
}
