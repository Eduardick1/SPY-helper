const {
  resolveLandingFolder,
  walkFilesByExtensions,
  readFileUtf8Safe,
  relFromLanding,
  linesForRegexMatches,
  formatLinesSuffix,
} = require("./landingUtils");

const PHP_OPEN_TAG = /<\?(php|=)/gi;

function checkIncludeStatement(projectPath) {
  const errors = [];
  const resolved = resolveLandingFolder(projectPath);
  if (!resolved.ok) {
    errors.push(...resolved.errors);
    return { errors, status: "failed" };
  }
  const { landingFolder } = resolved;

  walkFilesByExtensions(landingFolder, [".html", ".php"], (filePath) => {
    const read = readFileUtf8Safe(filePath, relFromLanding(landingFolder, filePath));
    if (!read.ok) {
      errors.push(`${relFromLanding(landingFolder, filePath)}: не удалось прочитать файл`);
      return;
    }
    const lines = linesForRegexMatches(read.content, PHP_OPEN_TAG);
    if (lines.length > 0) {
      errors.push(
        `${relFromLanding(landingFolder, filePath)}: обнаружены вставки PHP (<?php / <?=)${formatLinesSuffix(lines)}`
      );
    }
  });

  return { errors, status: errors.length === 0 ? "passed" : "failed" };
}

module.exports = checkIncludeStatement;
