const {
  resolveLandingFolder,
  getAllFilesByExtensions,
  relFromLanding,
  readFileUtf8Safe,
  linesForSubstring,
  formatLinesSuffix,
} = require("./landingUtils");

// Разрешённые префиксы внешних URL (CDN и служебные).
const ignoredUrls = [
  "http://www.w3.org/2000/svg",
  "http://www.w3.org/1999/xlink",
  "https://fonts.googleapis.com",
  "https://fonts.gstatic.com",
  "https://code.jquery.com",
  "https://ajax.googleapis.com",
  "https://cdn.jsdelivr.net",
  "https://scripts.converteai.net",
  "https://images.converteai.net",
];

function checkLinksInFiles(landingFolder) {
  const errors = [];
  const extensionsToCheck = [".html", ".php", ".css", ".js"];
  const allFiles = getAllFilesByExtensions(landingFolder, extensionsToCheck);

  const httpRegex = /http[s]?:\/\/[^\s"'>]+/g;

  for (const file of allFiles) {
    const read = readFileUtf8Safe(file, relFromLanding(landingFolder, file));
    if (!read.ok) {
      errors.push(`${relFromLanding(landingFolder, file)}: не удалось прочитать файл`);
      continue;
    }
    const original = read.content;
    let content = original.replace(/<svg[\s\S]*?<\/svg>/gi, "");

    const matches = content.match(httpRegex) || [];
    matches.forEach((url) => {
      const cleanUrl = url.trim().replace(/\/+$/, "");
      if (!ignoredUrls.some((ignoredUrl) => cleanUrl.startsWith(ignoredUrl))) {
        const lines = linesForSubstring(original, url, 20);
        errors.push(
          `${relFromLanding(landingFolder, file)} содержит внешнюю ссылку: ${url}${formatLinesSuffix(lines)}`
        );
      }
    });
  }

  return errors;
}

function checkExternalLinks(projectPath) {
  const resolved = resolveLandingFolder(projectPath);
  if (!resolved.ok) {
    return { errors: resolved.errors, status: "failed" };
  }
  const errors = checkLinksInFiles(resolved.landingFolder);
  return { errors, status: errors.length === 0 ? "passed" : "failed" };
}

module.exports = checkExternalLinks;
