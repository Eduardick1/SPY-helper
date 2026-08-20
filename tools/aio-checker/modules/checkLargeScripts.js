const path = require("path");
const {
  resolveLandingFolder,
  walkFilesByExtensions,
  readFileUtf8Safe,
  lineNumberAtIndex,
  formatLinesSuffix,
} = require("./landingUtils");

function checkLargeScripts(projectPath) {
  const errors = [];
  const resolved = resolveLandingFolder(projectPath);
  if (!resolved.ok) {
    return { errors: resolved.errors, status: "failed" };
  }
  const { landingFolder } = resolved;
  const scriptTagRegex = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;

  walkFilesByExtensions(landingFolder, [".html", ".php"], (filePath) => {
    const read = readFileUtf8Safe(filePath, path.relative(landingFolder, filePath));
    if (!read.ok) {
      errors.push(`${path.relative(landingFolder, filePath)}: не удалось прочитать файл`);
      return;
    }
    const content = read.content;
    const rel = path.relative(landingFolder, filePath).split(path.sep).join("/");
    let match;

    while ((match = scriptTagRegex.exec(content)) !== null) {
      const scriptAttributes = match[1];
      const scriptContent = match[2];

      if (/class=["'].*\bwhitelist\b.*["']/.test(scriptAttributes)) {
        continue;
      }

      const scriptLines = scriptContent.split("\n").filter((line) => line.trim().length > 0);

      if (scriptLines.length > 10) {
        const line = lineNumberAtIndex(content, match.index);
        errors.push(
          `${rel}: встроенный <script> без class="whitelist" содержит более 10 непустых строк (${scriptLines.length})${formatLinesSuffix([line])}`
        );
      }
    }
  });

  return {
    errors,
    status: errors.length === 0 ? "passed" : "failed",
  };
}

module.exports = checkLargeScripts;
