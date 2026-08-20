const fs = require("fs");
const path = require("path");
const {
  resolveLandingFolder,
  safeResolveUnderLanding,
  isPathInsideRoot,
  readFileUtf8Safe,
  lineNumberAtIndex,
  formatLinesSuffix,
} = require("./landingUtils");

function checkFavicon(projectPath) {
  const warnings = [];
  const faviconExtensions = [".ico", ".png", ".svg", ".jpg", ".jpeg", ".webp"];
  const imageFolders = ["img", "images"];
  let faviconPath;

  const resolved = resolveLandingFolder(projectPath);
  if (!resolved.ok) {
    return { message: resolved.errors.join("; "), status: "warning" };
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

  const faviconLinkRegex = /<link\s+[^>]*rel=["'](?:icon|shortcut icon)["'][^>]*>/i;
  const hrefRegex = /href=["']([^"']+)["']/i;

  const linkMatch = content.match(faviconLinkRegex);
  if (linkMatch) {
    const hrefMatch = linkMatch[0].match(hrefRegex);
    if (hrefMatch) {
      faviconPath = hrefMatch[1];
    }
  }

  if (!faviconPath) {
    const headIdx = content.search(/<head\b/i);
    const suf = headIdx >= 0 ? formatLinesSuffix([lineNumberAtIndex(content, headIdx)]) : "";
    warnings.push(
      `Тег <link rel='icon'> или <link rel='shortcut icon'> не найден в <head>.${suf}`
    );
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(faviconPath)) {
    const linkIdx = content.search(faviconLinkRegex);
    const suf = linkIdx >= 0 ? formatLinesSuffix([lineNumberAtIndex(content, linkIdx)]) : "";
    warnings.push(
      `Фавикон указан как внешний URL (${faviconPath}); проверка файла на диске пропущена.${suf}`
    );
  } else {
    const sanitizedFaviconPath = faviconPath.split("?")[0];

    let faviconExists = false;
    const rootResolved = safeResolveUnderLanding(landingFolder, sanitizedFaviconPath);
    if (rootResolved && fs.existsSync(rootResolved)) {
      faviconExists = true;
    } else {
      for (const folder of imageFolders) {
        const folderPath = path.resolve(landingFolder, folder, path.basename(sanitizedFaviconPath));
        if (isPathInsideRoot(landingFolder, folderPath) && fs.existsSync(folderPath)) {
          faviconExists = true;
          break;
        }
      }
    }

    const ext = path.extname(sanitizedFaviconPath).toLowerCase();
    if (!faviconExists || !faviconExtensions.includes(ext)) {
      const linkIdx = content.search(faviconLinkRegex);
      const suf = linkIdx >= 0 ? formatLinesSuffix([lineNumberAtIndex(content, linkIdx)]) : "";
      warnings.push(
        `Фавикон указан как ${faviconPath}, но файл отсутствует или имеет недопустимое расширение.${suf}`
      );
    }
  }

  if (warnings.length === 0) {
    return { message: "Фавикон подключен корректно", status: "passed" };
  }
  return { message: warnings.join("; "), status: "warning" };
}

module.exports = checkFavicon;
