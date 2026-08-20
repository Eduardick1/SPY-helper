const fs = require("fs");
const path = require("path");

/**
 * Статус одной проверки лендинга.
 * @typedef {"passed"|"failed"|"warning"} CheckStatus
 */

/**
 * Унифицированный результат проверки (модули могут заполнять только нужные поля).
 * @typedef {Object} CheckResult
 * @property {CheckStatus} status
 * @property {string[]} [errors]
 * @property {string[]} [warnings]
 * @property {string} [message]
 */

/**
 * @param {string} projectPath — каталог уровня `input` (внутри ровно одна подпапка лендинга).
 * @returns {{ ok: true, landingFolder: string } | { ok: false, errors: string[] }}
 */
function resolveLandingFolder(projectPath) {
  let items;
  try {
    items = fs.readdirSync(projectPath);
  } catch (e) {
    console.error(`[checker] Не удалось прочитать каталог: ${projectPath}: ${e.message}`);
    return { ok: false, errors: [`Не удалось прочитать каталог: ${projectPath}`] };
  }

  const folders = items.filter((item) => {
    try {
      return fs.statSync(path.join(projectPath, item)).isDirectory();
    } catch (err) {
      console.error(`[checker] stat ${path.join(projectPath, item)}: ${err.message}`);
      return false;
    }
  });

  if (folders.length !== 1) {
    return {
      ok: false,
      errors: [
        `Ожидается одна папка с лендингом в «${projectPath}», найдено подпапок: ${folders.length}`,
      ],
    };
  }

  return { ok: true, landingFolder: path.join(projectPath, folders[0]) };
}

/**
 * Проверяет, что `candidatePath` находится внутри `rootDir` (после path.resolve).
 * @param {string} rootDir
 * @param {string} candidatePath
 * @returns {boolean}
 */
function isPathInsideRoot(rootDir, candidatePath) {
  const root = path.resolve(rootDir);
  const candidate = path.resolve(candidatePath);
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Безопасно сопоставляет относительный путь из href/src с корнем лендинга.
 * Отбрасывает query/hash; абсолютные пути ОС и выход за пределы корня — null.
 * @param {string} landingFolder
 * @param {string} unsafeRelativePath
 * @returns {string | null} абсолютный путь к файлу или null
 */
function safeResolveUnderLanding(landingFolder, unsafeRelativePath) {
  if (unsafeRelativePath == null || typeof unsafeRelativePath !== "string") return null;
  const cleaned = unsafeRelativePath.split("?")[0].split("#")[0].trim();
  if (!cleaned) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(cleaned)) return null;
  if (cleaned.startsWith("//")) return null;
  if (path.isAbsolute(cleaned)) return null;
  const joined = path.resolve(landingFolder, cleaned);
  if (!isPathInsideRoot(landingFolder, joined)) return null;
  return joined;
}

/**
 * Путь для сообщений: относительно корня лендинга, слеши как в URL.
 * @param {string} landingFolder
 * @param {string} filePath
 * @returns {string}
 */
function relFromLanding(landingFolder, filePath) {
  return path.relative(landingFolder, filePath).split(path.sep).join("/");
}

/**
 * Рекурсивный список файлов с заданными расширениями (нижний регистр, с точкой).
 * @param {string} rootDir
 * @param {string[]} extensions — например ['.html', '.php']
 * @returns {string[]}
 */
function getAllFilesByExtensions(rootDir, extensions) {
  const out = [];

  function walk(dir) {
    let items;
    try {
      items = fs.readdirSync(dir);
    } catch (e) {
      console.error(`[checker] Не удалось прочитать каталог ${dir}: ${e.message}`);
      return;
    }
    for (const item of items) {
      const itemPath = path.join(dir, item);
      let stats;
      try {
        stats = fs.statSync(itemPath);
      } catch (e) {
        console.error(`[checker] stat ${itemPath}: ${e.message}`);
        continue;
      }
      if (stats.isDirectory()) {
        walk(itemPath);
      } else if (extensions.includes(path.extname(item).toLowerCase())) {
        out.push(itemPath);
      }
    }
  }

  walk(rootDir);
  return out;
}

/**
 * Обход каталога с вызовом callback для каждого файла с подходящим расширением.
 * @param {string} dir
 * @param {string[]} extensions
 * @param {(filePath: string) => void} onFile
 */
function walkFilesByExtensions(dir, extensions, onFile) {
  let items;
  try {
    items = fs.readdirSync(dir);
  } catch (e) {
    console.error(`[checker] Не удалось прочитать каталог ${dir}: ${e.message}`);
    return;
  }
  for (const item of items) {
    const itemPath = path.join(dir, item);
    let stats;
    try {
      stats = fs.statSync(itemPath);
    } catch (e) {
      console.error(`[checker] stat ${itemPath}: ${e.message}`);
      continue;
    }
    if (stats.isDirectory()) {
      walkFilesByExtensions(itemPath, extensions, onFile);
    } else if (extensions.includes(path.extname(item).toLowerCase())) {
      onFile(itemPath);
    }
  }
}

/**
 * @param {string} filePath
 * @param {string} [label]
 * @returns {{ ok: true, content: string } | { ok: false, error: string }}
 */
function readFileUtf8Safe(filePath, label) {
  try {
    return { ok: true, content: fs.readFileSync(filePath, "utf-8") };
  } catch (e) {
    console.error(`[checker] Ошибка чтения ${label || filePath}: ${e.message}`);
    return { ok: false, error: e.message };
  }
}

/**
 * Номер строки (с 1) для позиции символа `index` в тексте.
 * @param {string} content
 * @param {number} index
 * @returns {number}
 */
function lineNumberAtIndex(content, index) {
  const i = Math.max(0, Math.min(index, content.length));
  return content.slice(0, i).split(/\r?\n/).length;
}

/**
 * Номера строк всех вхождений regex (добавляет флаг g при необходимости).
 * @param {string} content
 * @param {RegExp} regex
 * @param {number} [maxMatches]
 * @returns {number[]}
 */
function linesForRegexMatches(content, regex, maxMatches = 200) {
  const flags = regex.flags.includes("g") ? regex.flags : `${regex.flags}g`;
  const re = new RegExp(regex.source, flags);
  const lines = new Set();
  let count = 0;
  let m;
  while ((m = re.exec(content)) !== null) {
    lines.add(lineNumberAtIndex(content, m.index));
    count++;
    if (count >= maxMatches) break;
    if (m[0].length === 0) {
      re.lastIndex++;
      if (re.lastIndex > content.length) break;
    }
  }
  return [...lines].sort((a, b) => a - b);
}

/**
 * Номера строк вхождений подстроки (для URL, путей в атрибутах).
 * @param {string} content
 * @param {string} sub
 * @param {number} [maxOccurrences]
 * @returns {number[]}
 */
function linesForSubstring(content, sub, maxOccurrences = 50) {
  if (sub == null || sub === "") return [];
  const lines = new Set();
  let from = 0;
  let occ = 0;
  while (from <= content.length && occ < maxOccurrences) {
    const i = content.indexOf(sub, from);
    if (i < 0) break;
    lines.add(lineNumberAtIndex(content, i));
    from = i + Math.max(1, sub.length);
    occ++;
  }
  return [...lines].sort((a, b) => a - b);
}

/**
 * Добавляет к сообщению суффикс « (стр. 1, 3)».
 * @param {number[]} lineNumbers — номера с 1
 * @returns {string}
 */
function formatLinesSuffix(lineNumbers) {
  if (!lineNumbers || lineNumbers.length === 0) return "";
  const u = [...new Set(lineNumbers)].sort((a, b) => a - b);
  if (u.length <= 8) {
    return ` (стр. ${u.join(", ")})`;
  }
  return ` (стр. ${u.slice(0, 8).join(", ")} … +${u.length - 8})`;
}

module.exports = {
  resolveLandingFolder,
  isPathInsideRoot,
  safeResolveUnderLanding,
  relFromLanding,
  getAllFilesByExtensions,
  walkFilesByExtensions,
  readFileUtf8Safe,
  lineNumberAtIndex,
  linesForRegexMatches,
  linesForSubstring,
  formatLinesSuffix,
};
