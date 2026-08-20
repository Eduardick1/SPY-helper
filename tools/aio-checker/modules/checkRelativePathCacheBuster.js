const {
  resolveLandingFolder,
  getAllFilesByExtensions,
  relFromLanding,
  readFileUtf8Safe,
  safeResolveUnderLanding,
  lineNumberAtIndex,
  formatLinesSuffix,
} = require("./landingUtils");

const RESOURCE_EXT_GROUP =
  "png|jpe?g|webp|gif|svg|avif|bmp|ico|mp4|webm|m4v|mov|ogv|mp3|wav|m4a|ogg|flac|woff2?|ttf|otf|eot|pdf";

const CSS_URL_REGEX = /url\(\s*(?:'([^']*)'|"([^"]*)"|([^)'"\s][^)]*?))\s*\)/g;
const CSS_IMPORT_REGEX = /@import\s+(?:url\(\s*)?(?:'([^']*)'|"([^"]*)")\s*\)?/g;
const JS_RESOURCE_STRING_REGEX = new RegExp(
  "(['\"`])([^'\"`\\r\\n]*?\\.(?:" + RESOURCE_EXT_GROUP + ")(?:\\?[^'\"`\\r\\n]*)?)\\1",
  "gi"
);

/** HTML/PHP: href и src в кавычках */
const HTML_ATTR_REF_REGEX = /(?:href|src)\s*=\s*(["'])((?:(?!\1).)*)\1/gi;

/**
 * Параметр версии `v` в query (cache-buster), без ложных срабатываний на `?variant=…`:
 * в строке query ищем только отдельный параметр `v` — после начала или после `&`,
 * далее `=`, следующий `&` или конец строки. Примеры: `?v=3`, `?x=1&v=2`, `?v`, `?v&x=1`.
 * Не совпадает с `variant=1`, `foo=bar` и т.п.
 *
 * @param {string} fullRef — полное значение атрибута/строки (с query), как в разметке
 * @returns {boolean}
 */
function hasVersionCacheBusterQuery(fullRef) {
  if (fullRef == null || typeof fullRef !== "string") return false;
  const noHash = fullRef.split("#")[0];
  const q = noHash.indexOf("?");
  if (q < 0) return false;
  const query = noHash.slice(q + 1);
  return /(?:^|[&])v(?:=|(?=&)|$)/.test(query);
}

function isExternalOrIgnored(value) {
  if (!value) return true;
  const v = value.trim();
  if (v === "") return true;
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return true;
  if (v.startsWith("//")) return true;
  if (v.startsWith("#")) return true;
  return false;
}

/**
 * Локальный путь под лендингом: как в checkLinkedFiles / checkCdnPaths — внешние и
 * неразрешимые под корень отбрасываются; для решения «локально ли» query отрезается внутри safeResolveUnderLanding.
 *
 * @param {string} landingFolder
 * @param {string} rawRef
 * @returns {boolean}
 */
function isRelativeLocalUnderLanding(landingFolder, rawRef) {
  const pathOnly = rawRef.split("#")[0].split("?")[0].trim();
  if (!pathOnly) return false;
  if (isExternalOrIgnored(pathOnly)) return false;
  return safeResolveUnderLanding(landingFolder, rawRef) != null;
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

function collectHtmlPhpReferences(content) {
  const refs = [];
  HTML_ATTR_REF_REGEX.lastIndex = 0;
  let m;
  while ((m = HTML_ATTR_REF_REGEX.exec(content)) !== null) {
    refs.push({ value: m[2].trim(), index: m.index });
  }
  return refs;
}

function checkRelativePathCacheBuster(projectPath) {
  const errors = [];
  const resolved = resolveLandingFolder(projectPath);
  if (!resolved.ok) {
    return { errors: resolved.errors, status: "failed" };
  }
  const { landingFolder } = resolved;

  const htmlPhpFiles = getAllFilesByExtensions(landingFolder, [".html", ".php"]);
  const cssFiles = getAllFilesByExtensions(landingFolder, [".css"]);
  const jsFiles = getAllFilesByExtensions(landingFolder, [".js"]);

  function pushViolations(rel, content, refs) {
    const linesByValue = new Map();
    for (const { value, index } of refs) {
      if (!isRelativeLocalUnderLanding(landingFolder, value)) continue;
      if (!hasVersionCacheBusterQuery(value)) continue;
      const line = lineNumberAtIndex(content, index);
      if (!linesByValue.has(value)) linesByValue.set(value, new Set());
      linesByValue.get(value).add(line);
    }
    for (const [value, linesSet] of linesByValue) {
      const lines = [...linesSet].sort((a, b) => a - b);
      errors.push(
        `${rel}: в относительном пути к ресурсу запрещён cache-buster «?v» (проблемы Docker/архива): «${value}»${formatLinesSuffix(lines)}`
      );
    }
  }

  for (const filePath of htmlPhpFiles) {
    const rel = relFromLanding(landingFolder, filePath);
    const read = readFileUtf8Safe(filePath, rel);
    if (!read.ok) {
      errors.push(`${rel}: не удалось прочитать файл`);
      continue;
    }
    pushViolations(rel, read.content, collectHtmlPhpReferences(read.content));
  }

  for (const filePath of cssFiles) {
    const rel = relFromLanding(landingFolder, filePath);
    const read = readFileUtf8Safe(filePath, rel);
    if (!read.ok) {
      errors.push(`${rel}: не удалось прочитать файл`);
      continue;
    }
    pushViolations(rel, read.content, collectCssReferences(read.content));
  }

  for (const filePath of jsFiles) {
    const rel = relFromLanding(landingFolder, filePath);
    const read = readFileUtf8Safe(filePath, rel);
    if (!read.ok) {
      errors.push(`${rel}: не удалось прочитать файл`);
      continue;
    }
    pushViolations(rel, read.content, collectScriptReferences(read.content));
  }

  return { errors, status: errors.length === 0 ? "passed" : "failed" };
}

module.exports = checkRelativePathCacheBuster;
module.exports.hasVersionCacheBusterQuery = hasVersionCacheBusterQuery;
module.exports.isRelativeLocalUnderLanding = isRelativeLocalUnderLanding;
