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

const REQUIRED_AIO_OFFER_NAME_MACRO =
  "{{aio.visit.fields.offer_name.for_visitors}}";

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

function checkFbclidMacro(projectPath) {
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
    }
  }

  const indexFiles = ["index.html", "index.php"]
    .map((name) => path.join(landingFolder, name))
    .filter((p) => fs.existsSync(p));

  let indexContent = "";
  for (const p of indexFiles) {
    const read = readFileUtf8Safe(p, path.basename(p));
    if (read.ok) indexContent += read.content;
  }

  const hasFormMacro = indexContent.includes("{{form}}");
  if (expectFormMacro && !hasFormMacro) {
    errors.push(
      "В checker.config.json expectFormMacro: true, но в index не найден макрос {{form}}"
    );
  }
  if (expectFormMacro) {
    if (indexContent.includes("{{link}}")) {
      const lines = linesForSubstring(indexContent, "{{link}}", 50);
      errors.push(
        `В index при expectFormMacro: true запрещён макрос {{link}}${formatLinesSuffix(lines)}`
      );
    }
    if (indexContent.includes("{offer}")) {
      const lines = linesForSubstring(indexContent, "{offer}", 50);
      errors.push(
        `В index при expectFormMacro: true не допускается устаревший макрос {offer} (контекст шаблона с {{form}})${formatLinesSuffix(lines)}`
      );
    }
  }
  if (!expectFormMacro && hasFormMacro) {
    const parts = [];
    for (const p of indexFiles) {
      const read = readFileUtf8Safe(p, path.basename(p));
      if (read.ok) {
        const lines = linesForSubstring(read.content, "{{form}}", 30);
        if (lines.length) {
          parts.push(`${path.basename(p)}: ${lines.join(", ")}`);
        }
      }
    }
    errors.push(
      `Макрос {{form}} найден в index, а в checker.config.json expectFormMacro: false` +
        (parts.length ? ` (строки: ${parts.join("; ")})` : "")
    );
  }
  if (!expectFormMacro && !indexContent.includes("{{link}}")) {
    errors.push(
      "В checker.config.json expectFormMacro: false, но в index не найден обязательный макрос {{link}}"
    );
  }
  if (
    indexFiles.length > 0 &&
    !indexContent.includes(REQUIRED_AIO_OFFER_NAME_MACRO)
  ) {
    errors.push(
      `В index не найден обязательный макрос ${REQUIRED_AIO_OFFER_NAME_MACRO}`
    );
  }

  const status = errors.length === 0 ? "passed" : "failed";
  const message = errors.length === 0 ? "" : errors.join("; ");
  return { errors, message, status };
}

module.exports = checkFbclidMacro;
