const fs = require("fs");
const path = require("path");
const { pathToFileURL } = require("url");
const puppeteer = require("puppeteer");
const {
  resolveLandingFolder,
  safeResolveUnderLanding,
  relFromLanding,
  readFileUtf8Safe,
  linesForSubstring,
  formatLinesSuffix,
} = require("./landingUtils");

const NAV_TIMEOUT_MS = 30_000;

async function checkLinkedFiles(projectPath) {
  const errors = [];
  const resolved = resolveLandingFolder(projectPath);
  if (!resolved.ok) {
    return { errors: resolved.errors, status: "failed" };
  }
  const { landingFolder } = resolved;

  const requiredFiles = ["index.html", "index.php"];
  const indexFile = fs.readdirSync(landingFolder).find((file) => requiredFiles.includes(file));

  if (!indexFile) {
    return { errors: ["Не найден файл index.html или index.php"], status: "failed" };
  }

  const indexPath = path.join(landingFolder, indexFile);
  const indexRead = readFileUtf8Safe(indexPath, indexFile);
  const indexSource = indexRead.ok ? indexRead.content : "";
  const fileUrl = pathToFileURL(indexPath).href;

  const launchOpts = {
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
    ],
  };
  if (process.env.PUPPETEER_EXECUTABLE_PATH) {
    launchOpts.executablePath = process.env.PUPPETEER_EXECUTABLE_PATH;
  }

  let browser;
  try {
    browser = await puppeteer.launch(launchOpts);
    const page = await browser.newPage();
    page.setDefaultNavigationTimeout(NAV_TIMEOUT_MS);
    page.setDefaultTimeout(NAV_TIMEOUT_MS);
    await page.goto(fileUrl, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS });

    /* eslint-disable no-undef -- выполняется внутри Chromium (Puppeteer) */
    const linkedFiles = await page.evaluate(() => {
      const elements = Array.from(document.querySelectorAll("link[href], script[src]"));
      return elements.map((el) => ({
        tag: el.tagName.toLowerCase(),
        file: el.getAttribute("href") || el.getAttribute("src"),
      }));
    });
    /* eslint-enable no-undef */

    linkedFiles.forEach(({ tag, file }) => {
      if (file && !file.startsWith("http") && !file.startsWith("//")) {
        const refBase = file.split("?")[0];
        const lineSuffix = formatLinesSuffix(linesForSubstring(indexSource, refBase, 25));

        const safePath = safeResolveUnderLanding(landingFolder, file);
        if (safePath == null) {
          errors.push(
            `${tag.toUpperCase()}: ${file} — недопустимый путь (выход за пределы лендинга или абсолютный URL пути)${lineSuffix}`
          );
          return;
        }
        if (!fs.existsSync(safePath)) {
          errors.push(
            `${tag.toUpperCase()}: ${file} — файл не найден (${relFromLanding(landingFolder, safePath)})${lineSuffix}`
          );
        }
      }
    });
  } catch (e) {
    errors.push(`Puppeteer: ${e.message}`);
    return { errors, status: "failed" };
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
  }

  return { errors, status: errors.length === 0 ? "passed" : "failed" };
}

module.exports = checkLinkedFiles;
