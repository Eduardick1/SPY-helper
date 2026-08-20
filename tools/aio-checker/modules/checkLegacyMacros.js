const fs = require("fs");
const path = require("path");
const {
  resolveLandingFolder,
  getAllFilesByExtensions,
  relFromLanding,
  readFileUtf8Safe,
  linesForSubstring,
  formatLinesSuffix,
} = require("./landingUtils");

const OFFER_LITERAL = "{offer}";
const OFFER_BRAND_LITERAL = "{_offer_value:brand_name}";
const FBCLID_LITERAL = "{_fbclid}";

function loadCheckerConfig(projectRoot) {
  const configPath = path.join(projectRoot, "checker.config.json");
  if (!fs.existsSync(configPath)) {
    return { expectFormMacro: false };
  }
  try {
    const raw = fs.readFileSync(configPath, "utf-8");
    const parsed = JSON.parse(raw);
    return {
      expectFormMacro: Boolean(parsed.expectFormMacro),
    };
  } catch (e) {
    console.error(
      `[checker] checker.config.json не прочитан или повреждён (${configPath}): ${e.message}`
    );
    return { expectFormMacro: false };
  }
}

function checkLegacyMacros(projectPath) {
  const errors = [];
  const resolved = resolveLandingFolder(projectPath);
  if (!resolved.ok) {
    const msg = resolved.errors;
    return { errors: msg, message: msg.join("; "), status: "failed" };
  }
  const { landingFolder } = resolved;
  const projectRoot = path.dirname(projectPath);
  const { expectFormMacro } = loadCheckerConfig(projectRoot);

  const trackedExts = [".html", ".php", ".js", ".css"];
  const filesToScan = getAllFilesByExtensions(landingFolder, trackedExts);

  for (const filePath of filesToScan) {
    const read = readFileUtf8Safe(filePath, relFromLanding(landingFolder, filePath));
    if (!read.ok) {
      errors.push(`${relFromLanding(landingFolder, filePath)}: не удалось прочитать файл`);
      continue;
    }
    const content = read.content;
    const rel = relFromLanding(landingFolder, filePath);
    const base = path.basename(filePath).toLowerCase();
    const skipOfferHere =
      expectFormMacro && (base === "index.html" || base === "index.php");

    if (content.includes(OFFER_LITERAL) && !skipOfferHere) {
      const lines = linesForSubstring(content, OFFER_LITERAL, 50);
      errors.push(`${rel}: запрещён устаревший макрос {offer}${formatLinesSuffix(lines)}`);
    }
    if (content.includes(OFFER_BRAND_LITERAL)) {
      const lines = linesForSubstring(content, OFFER_BRAND_LITERAL, 50);
      errors.push(
        `${rel}: запрещён устаревший макрос {_offer_value:brand_name}${formatLinesSuffix(lines)}`
      );
    }
    if (content.includes(FBCLID_LITERAL)) {
      const lines = linesForSubstring(content, FBCLID_LITERAL, 50);
      errors.push(`${rel}: запрещён устаревший макрос {_fbclid}${formatLinesSuffix(lines)}`);
    }
  }

  const status = errors.length === 0 ? "passed" : "failed";
  const message = errors.length === 0 ? "" : errors.join("; ");
  return { errors, message, status };
}

module.exports = checkLegacyMacros;
