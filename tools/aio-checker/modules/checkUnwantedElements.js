const {
  resolveLandingFolder,
  getAllFilesByExtensions,
  relFromLanding,
  readFileUtf8Safe,
  linesForRegexMatches,
  formatLinesSuffix,
} = require("./landingUtils");

// Разрешённые «свои» вставки (secimg и т.п.) — вырезаются перед проверкой запретов.
const allowedObjects = [
  /<object[^>]*data="(?:img|images)\/secimg\.svg\?o=\{offer_id}&l=\{landing_id}"[^>]*>/i,
  /<img[^>]*src="(?:img|images)\/secimg\.svg"[^>]*>/i,
  /<object[^>]*type="image\/svg\+xml"[^>]*>/i,
];

function checkUnwantedElements(projectPath) {
  const errors = [];
  const resolved = resolveLandingFolder(projectPath);
  if (!resolved.ok) {
    return { errors: resolved.errors, status: "failed" };
  }
  const { landingFolder } = resolved;
  const extensionsToCheck = [".html", ".php"];
  const allFiles = getAllFilesByExtensions(landingFolder, extensionsToCheck);

  const unwantedPatterns = [
    { name: "object", regex: /<object\b[^>]*>/gi },
    { name: "iframe", regex: /<iframe\b[^>]*>/gi },
    { name: "noscript", regex: /<noscript\b[^>]*>/gi },
    { name: "form", regex: /<form\b[^>]*>/gi },
    { name: "onload attribute", regex: /\bonload=["'].*?["']/gi },
    { name: "base64 string", regex: /base64,/gi },
  ];

  for (const file of allFiles) {
    const read = readFileUtf8Safe(file, relFromLanding(landingFolder, file));
    if (!read.ok) {
      errors.push(`${relFromLanding(landingFolder, file)}: не удалось прочитать файл`);
      continue;
    }
    let content = read.content;
    content = content.replace(/<svg[\s\S]*?<\/svg>/gi, "");

    const filteredContent = allowedObjects.reduce(
      (acc, allowedObject) => acc.replace(allowedObject, ""),
      content
    );

    const rel = relFromLanding(landingFolder, file);
    unwantedPatterns.forEach(({ name, regex }) => {
      regex.lastIndex = 0;
      if (!regex.test(filteredContent)) return;
      regex.lastIndex = 0;
      const lines = linesForRegexMatches(filteredContent, regex);
      errors.push(`${rel}: запрещённый элемент — ${name}${formatLinesSuffix(lines)}`);
    });
  }

  return {
    errors,
    status: errors.length === 0 ? "passed" : "failed",
  };
}

module.exports = checkUnwantedElements;
