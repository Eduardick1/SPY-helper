const fs = require("fs");
const {
  resolveLandingFolder,
  getAllFilesByExtensions,
  relFromLanding,
} = require("./landingUtils");

const IMAGE_EXT = [".jpg", ".jpeg", ".png", ".gif", ".webp", ".svg", ".avif"];

function checkImageSizes(projectPath) {
  const errors = [];
  const warnings = [];
  const resolved = resolveLandingFolder(projectPath);
  if (!resolved.ok) {
    return { errors: resolved.errors, warnings: [], status: "failed" };
  }
  const { landingFolder } = resolved;
  const allImages = getAllFilesByExtensions(landingFolder, IMAGE_EXT);

  for (const imagePath of allImages) {
    const stats = fs.statSync(imagePath);
    const relativePath = relFromLanding(landingFolder, imagePath);

    if (stats.size > 200 * 1024) {
      errors.push(`${relativePath} — размер больше 200 KB (${(stats.size / 1024).toFixed(1)} KB)`);
    } else if (stats.size > 100 * 1024) {
      warnings.push(
        `${relativePath} — размер больше 100 KB и не больше 200 KB (${(stats.size / 1024).toFixed(1)} KB)`
      );
    }
  }

  let status = "passed";
  if (errors.length > 0) {
    status = "failed";
  } else if (warnings.length > 0) {
    status = "warning";
  }

  return { errors, warnings, status };
}

module.exports = checkImageSizes;
