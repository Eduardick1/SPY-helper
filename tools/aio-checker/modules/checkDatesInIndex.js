const fs = require("fs");
const path = require("path");
const {
  resolveLandingFolder,
  readFileUtf8Safe,
  linesForSubstring,
  formatLinesSuffix,
} = require("./landingUtils");

function checkDatesInIndex(projectPath) {
  const errors = [];
  const resolved = resolveLandingFolder(projectPath);
  if (!resolved.ok) {
    return { message: resolved.errors.join("; "), status: "failed" };
  }
  const { landingFolder } = resolved;

  const indexFile = fs.readdirSync(landingFolder).find(
    (file) => file === "index.html" || file === "index.php"
  );

  if (!indexFile) {
    return { message: "Файл index.html или index.php не найден", status: "failed" };
  }

  const indexPath = path.join(landingFolder, indexFile);
  const read = readFileUtf8Safe(indexPath, indexFile);
  if (!read.ok) {
    return { message: `Не удалось прочитать ${indexFile}`, status: "failed" };
  }
  const content = read.content;

  const withoutSVGContent = content.replace(/<svg[\s\S]*?<\/svg>/gi, "");

  const withoutAttributesContent = withoutSVGContent.replace(
    /<[^>]*=["'].*?\b\d+[./\s]\d+.*?["'][^>]*>/gi,
    ""
  );

  const dateRegex =
    /\b(?:\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{1,2}\s+(?:january|february|march|april|may|june|july|august|september|october|november|december)|(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2}(?:,\s*\d{4})?)\b(?![-\d\s]{2,})/gi;

  const phoneRegex = /\b\d{1,3}[-\s]\d{1,3}[-\s]\d{1,4}\b/;

  const dates = (withoutAttributesContent.match(dateRegex) || []).filter(
    (date) => !phoneRegex.test(date)
  );

  if (dates.length > 0) {
    const lineSet = new Set();
    for (const d of dates) {
      for (const ln of linesForSubstring(content, d, 40)) {
        lineSet.add(ln);
      }
    }
    const lines = [...lineSet].sort((a, b) => a - b);
    errors.push(
      `Обнаружены статические даты (${dates.join(", ")}). Все даты должны быть подключены через JavaScript.${formatLinesSuffix(lines)}`
    );
  }

  if (errors.length === 0) {
    return { message: "Даты подключены корректно через JavaScript", status: "passed" };
  }
  return { message: errors.join("; "), status: "failed" };
}

module.exports = checkDatesInIndex;
