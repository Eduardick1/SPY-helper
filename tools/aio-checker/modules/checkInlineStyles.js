const {
  resolveLandingFolder,
  walkFilesByExtensions,
  readFileUtf8Safe,
  relFromLanding,
  linesForRegexMatches,
  formatLinesSuffix,
} = require("./landingUtils");

const styleTagRegex = /<style\b[^>]*>/gi;

function checkInlineStyles(projectPath) {
  const errors = [];
  const resolved = resolveLandingFolder(projectPath);
  if (!resolved.ok) {
    return { errors: resolved.errors, status: "failed" };
  }
  const { landingFolder } = resolved;

  walkFilesByExtensions(landingFolder, [".html", ".php"], (filePath) => {
    const read = readFileUtf8Safe(filePath, relFromLanding(landingFolder, filePath));
    if (!read.ok) {
      errors.push(`${relFromLanding(landingFolder, filePath)}: не удалось прочитать файл`);
      return;
    }
    const content = read.content;
    const rel = relFromLanding(landingFolder, filePath);
    const lines = linesForRegexMatches(content, styleTagRegex);
    if (lines.length > 0) {
      errors.push(
        `${rel}: запрещён тег <style> (подключайте стили через внешние .css)${formatLinesSuffix(lines)}`
      );
    }
  });

  return {
    errors,
    status: errors.length === 0 ? "passed" : "failed",
  };
}

module.exports = checkInlineStyles;
