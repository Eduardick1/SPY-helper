const fs = require("fs");
const path = require("path");
const { resolveLandingFolder, relFromLanding } = require("./landingUtils");

function checkCssFileSizes(projectPath) {
  const warnings = [];
  const errors = [];
  const cssFiles = [];

  const resolved = resolveLandingFolder(projectPath);
  if (!resolved.ok) {
    return {
      message: resolved.errors.join("; "),
      status: "failed",
    };
  }
  const { landingFolder } = resolved;

  function findCssFiles(dir) {
    const items = fs.readdirSync(dir);
    for (const item of items) {
      const itemPath = path.join(dir, item);
      const stats = fs.statSync(itemPath);
      if (stats.isDirectory()) {
        findCssFiles(itemPath);
      } else if (path.extname(itemPath).toLowerCase() === ".css") {
        cssFiles.push({ path: itemPath, size: stats.size });
      }
    }
  }

  findCssFiles(landingFolder);

  cssFiles.forEach(({ path: cssPath, size }) => {
    const sizeKB = size / 1024;
    const rel = relFromLanding(landingFolder, cssPath);
    if (sizeKB >= 50 && sizeKB <= 150) {
      warnings.push(`${rel} — ${sizeKB.toFixed(2)} KB (допустимо до 50 KB без предупреждения)`);
    } else if (sizeKB > 150) {
      errors.push(`${rel} — ${sizeKB.toFixed(2)} KB (лимит 150 KB)`);
    }
  });

  if (errors.length > 0) {
    return {
      message: `CSS превышает 150 KB: ${errors.join("; ")}`,
      status: "failed",
    };
  }
  if (warnings.length > 0) {
    return {
      message: `CSS 50–150 KB (предупреждение): ${warnings.join("; ")}`,
      status: "warning",
    };
  }
  return {
    message: "Размер всех CSS файлов в норме (меньше 50 KB)",
    status: "passed",
  };
}

module.exports = checkCssFileSizes;
