const fs = require("fs");
const path = require("path");
const { resolveLandingFolder, relFromLanding } = require("./landingUtils");

const FORBIDDEN_STYLLER_NAMES = new Set([
  "imgsec.svg",
  "secimg.svg",
  "sec-img.svg",
  "sec_img.svg",
]);

function walkFiles(dir, onFile) {
  for (const item of fs.readdirSync(dir)) {
    const itemPath = path.join(dir, item);
    const stats = fs.statSync(itemPath);
    if (stats.isDirectory()) {
      walkFiles(itemPath, onFile);
    } else {
      onFile(itemPath, item);
    }
  }
}

function checkRequiredElements(projectPath) {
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

  walkFiles(landingFolder, (filePath, baseName) => {
    if (FORBIDDEN_STYLLER_NAMES.has(baseName.toLowerCase())) {
      errors.push(`Запрещённый файл стиллера: ${relFromLanding(landingFolder, filePath)}`);
    }
  });

  if (errors.length === 0) {
    return { message: "Запрещённые файлы стиллера не найдены", status: "passed" };
  }
  return { message: errors.join("; "), status: "failed" };
}

module.exports = checkRequiredElements;
