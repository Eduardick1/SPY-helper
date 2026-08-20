const {
  resolveLandingFolder,
  getAllFilesByExtensions,
  relFromLanding,
  readFileUtf8Safe,
  linesForRegexMatches,
  formatLinesSuffix,
} = require("./landingUtils");

function checkBase64AndAtob(projectPath) {
  const errors = [];
  const resolved = resolveLandingFolder(projectPath);
  if (!resolved.ok) {
    return { errors: resolved.errors, status: "failed" };
  }
  const { landingFolder } = resolved;
  const extensionsToCheck = [".html", ".php", ".js", ".css"];
  const allFiles = getAllFilesByExtensions(landingFolder, extensionsToCheck);

  const patterns = [
    { name: "base64", regex: /base64,/gi },
    { name: "atob", regex: /\batob\b/gi },
  ];

  for (const file of allFiles) {
    const read = readFileUtf8Safe(file, relFromLanding(landingFolder, file));
    if (!read.ok) {
      errors.push(`${relFromLanding(landingFolder, file)}: не удалось прочитать файл`);
      continue;
    }
    const content = read.content;
    const rel = relFromLanding(landingFolder, file);

    patterns.forEach(({ name, regex }) => {
      regex.lastIndex = 0;
      if (!regex.test(content)) return;
      regex.lastIndex = 0;
      const lines = linesForRegexMatches(content, regex);
      errors.push(`${rel} содержит использование ${name}${formatLinesSuffix(lines)}`);
    });
  }

  return {
    errors,
    status: errors.length === 0 ? "passed" : "failed",
  };
}

module.exports = checkBase64AndAtob;
