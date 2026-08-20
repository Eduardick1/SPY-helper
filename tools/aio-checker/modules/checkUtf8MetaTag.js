const fs = require("fs");
const path = require("path");
const {
  resolveLandingFolder,
  readFileUtf8Safe,
  lineNumberAtIndex,
  formatLinesSuffix,
} = require("./landingUtils");

const META_TAG_REGEX = /<meta\b[^>]*>/gi;
const CHARSET_ATTR_REGEX = /\bcharset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;
const HTTP_EQUIV_ATTR_REGEX =
  /\bhttp-equiv\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;
const CONTENT_ATTR_REGEX = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;

function getAttrValue(tag, regex) {
  const match = tag.match(regex);
  if (!match) return "";
  return String(match[1] || match[2] || match[3] || "").trim();
}

function hasValidUtf8Meta(metaTag) {
  const charsetValue = getAttrValue(metaTag, CHARSET_ATTR_REGEX).toLowerCase();
  if (charsetValue === "utf-8") {
    return true;
  }

  const httpEquivValue = getAttrValue(metaTag, HTTP_EQUIV_ATTR_REGEX).toLowerCase();
  const contentValue = getAttrValue(metaTag, CONTENT_ATTR_REGEX).toLowerCase();
  if (httpEquivValue !== "content-type") {
    return false;
  }

  return /\bcharset\s*=\s*utf-8\b/i.test(contentValue);
}

function findDeclaredCharsets(metaTags) {
  const charsets = [];
  for (const { tag } of metaTags) {
    const directCharset = getAttrValue(tag, CHARSET_ATTR_REGEX);
    if (directCharset) {
      charsets.push(directCharset.toLowerCase());
      continue;
    }

    const httpEquivValue = getAttrValue(tag, HTTP_EQUIV_ATTR_REGEX).toLowerCase();
    if (httpEquivValue !== "content-type") continue;

    const contentValue = getAttrValue(tag, CONTENT_ATTR_REGEX).toLowerCase();
    const m = contentValue.match(/\bcharset\s*=\s*([^\s;]+)/i);
    if (m && m[1]) {
      charsets.push(String(m[1]).toLowerCase());
    }
  }
  return [...new Set(charsets)];
}

function collectMetaTags(content) {
  const tags = [];
  META_TAG_REGEX.lastIndex = 0;
  let match;
  while ((match = META_TAG_REGEX.exec(content)) !== null) {
    tags.push({ tag: match[0], line: lineNumberAtIndex(content, match.index) });
  }
  return tags;
}

function checkUtf8MetaTag(projectPath) {
  const errors = [];
  const resolved = resolveLandingFolder(projectPath);
  if (!resolved.ok) {
    const msg = resolved.errors;
    return { errors: msg, message: msg.join("; "), status: "failed" };
  }
  const { landingFolder } = resolved;

  const indexFiles = ["index.html", "index.php"]
    .map((name) => path.join(landingFolder, name))
    .filter((p) => fs.existsSync(p));

  if (indexFiles.length === 0) {
    const msg = "Файл index.html или index.php не найден";
    return { errors: [msg], message: msg, status: "failed" };
  }

  for (const filePath of indexFiles) {
    const fileName = path.basename(filePath);
    const read = readFileUtf8Safe(filePath, fileName);
    if (!read.ok) {
      errors.push(`${fileName}: не удалось прочитать файл`);
      continue;
    }

    const metaTags = collectMetaTags(read.content);
    const metaLines = metaTags.map(({ line }) => line);
    const validLines = metaTags
      .filter(({ tag }) => hasValidUtf8Meta(tag))
      .map(({ line }) => line);

    if (validLines.length > 0) {
      continue;
    }

    const declaredCharsets = findDeclaredCharsets(metaTags);
    const details =
      declaredCharsets.length > 0
        ? ` Обнаружены charset: ${declaredCharsets.join(", ")}.`
        : " Тег <meta charset=\"UTF-8\"> или эквивалент через http-equiv не найден.";
    errors.push(`${fileName}:${details}${formatLinesSuffix(metaLines)}`);
  }

  const status = errors.length === 0 ? "passed" : "failed";
  const message = errors.length === 0 ? "" : errors.join("; ");
  return { errors, message, status };
}

module.exports = checkUtf8MetaTag;
