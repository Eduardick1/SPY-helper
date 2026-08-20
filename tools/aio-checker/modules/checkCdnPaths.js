const path = require("path");
const {
  resolveLandingFolder,
  getAllFilesByExtensions,
  relFromLanding,
  readFileUtf8Safe,
  lineNumberAtIndex,
  formatLinesSuffix,
} = require("./landingUtils");

const REQUIRED_PREFIX = "{{cdn}}/";

const STYLE_EXTS = [".css", ".scss", ".sass", ".less"];
const SCRIPT_EXTS = [".js", ".mjs", ".cjs", ".ts"];
const TRACKED_EXTS = [...STYLE_EXTS, ...SCRIPT_EXTS];

const RESOURCE_EXT_GROUP =
  "png|jpe?g|webp|gif|svg|avif|bmp|ico|mp4|webm|m4v|mov|ogv|mp3|wav|m4a|ogg|flac|woff2?|ttf|otf|eot|pdf";

const CSS_URL_REGEX = /url\(\s*(?:'([^']*)'|"([^"]*)"|([^)'"\s][^)]*?))\s*\)/g;
const CSS_IMPORT_REGEX = /@import\s+(?:url\(\s*)?(?:'([^']*)'|"([^"]*)")\s*\)?/g;
const JS_RESOURCE_STRING_REGEX = new RegExp(
  "(['\"`])([^'\"`\\r\\n]*?\\.(?:" + RESOURCE_EXT_GROUP + ")(?:\\?[^'\"`\\r\\n]*)?)\\1",
  "gi"
);

function isExternalOrIgnored(value) {
  if (!value) return true;
  const v = value.trim();
  if (v === "") return true;
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return true;
  if (v.startsWith("//")) return true;
  if (v.startsWith("#")) return true;
  return false;
}

function collectCssReferences(content) {
  const refs = [];
  CSS_URL_REGEX.lastIndex = 0;
  let m;
  while ((m = CSS_URL_REGEX.exec(content)) !== null) {
    const value = (m[1] != null ? m[1] : m[2] != null ? m[2] : m[3] || "").trim();
    refs.push({ value, index: m.index });
  }
  CSS_IMPORT_REGEX.lastIndex = 0;
  while ((m = CSS_IMPORT_REGEX.exec(content)) !== null) {
    const value = (m[1] != null ? m[1] : m[2] || "").trim();
    refs.push({ value, index: m.index });
  }
  return refs;
}

function collectScriptReferences(content) {
  const refs = [];
  JS_RESOURCE_STRING_REGEX.lastIndex = 0;
  let m;
  while ((m = JS_RESOURCE_STRING_REGEX.exec(content)) !== null) {
    refs.push({ value: m[2].trim(), index: m.index });
  }
  return refs;
}

function checkCdnPaths(projectPath) {
  const errors = [];
  const resolved = resolveLandingFolder(projectPath);
  if (!resolved.ok) {
    return { errors: resolved.errors, status: "failed" };
  }
  const { landingFolder } = resolved;

  const files = getAllFilesByExtensions(landingFolder, TRACKED_EXTS);

  for (const filePath of files) {
    const rel = relFromLanding(landingFolder, filePath);
    const read = readFileUtf8Safe(filePath, rel);
    if (!read.ok) {
      errors.push(`${rel}: не удалось прочитать файл`);
      continue;
    }
    const content = read.content;
    const ext = path.extname(filePath).toLowerCase();
    const refs = STYLE_EXTS.includes(ext)
      ? collectCssReferences(content)
      : collectScriptReferences(content);

    const linesByPath = new Map();
    for (const { value, index } of refs) {
      if (isExternalOrIgnored(value)) continue;
      if (value.startsWith(REQUIRED_PREFIX)) continue;
      const line = lineNumberAtIndex(content, index);
      if (!linesByPath.has(value)) linesByPath.set(value, new Set());
      linesByPath.get(value).add(line);
    }

    for (const [value, linesSet] of linesByPath) {
      const lines = [...linesSet].sort((a, b) => a - b);
      errors.push(
        `${rel}: ссылка «${value}» не начинается с «${REQUIRED_PREFIX}»${formatLinesSuffix(lines)}`
      );
    }
  }

  return { errors, status: errors.length === 0 ? "passed" : "failed" };
}

module.exports = checkCdnPaths;
