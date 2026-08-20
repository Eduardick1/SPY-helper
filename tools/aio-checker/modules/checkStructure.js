const fs = require("fs");
const path = require("path");
const { resolveLandingFolder } = require("./landingUtils");

// Игнорируемые файлы и папки в корне
const ignoredFiles = [".DS_Store", "Thumbs.db", ".idea", ".vscode", "node_modules"];
const requiredFiles = ["index.html", "index.php"];
const requiredFolders = ["img", "images", "css", "styles"];
const optionalFolders = ["fonts", "font", "js", "video"];
const allowedExtensions = {
  img: [".jpg", ".jpeg", ".png", ".gif", ".svg", ".webp", ".avif"],
  images: [".jpg", ".jpeg", ".png", ".gif", ".svg", ".webp", ".avif"],
  css: [".css"],
  styles: [".css"],
  fonts: [".woff", ".woff2", ".ttf", ".otf", ".eot"],
  font: [".woff", ".woff2", ".ttf", ".otf", ".eot"],
  js: [".js"],
  video: [
    ".mp4",
    ".avi",
    ".mov",
    ".mkv",
    ".webm",
    ".flv",
    ".wmv",
    ".mpeg",
    ".mpg",
    ".3gp",
  ],
  favicon: [".ico", ".png", ".svg", ".jpg", ".jpeg", ".webp"], // добавлен webp для фавиконов
};

function checkStructure(projectPath) {
  const errors = [];
  const resolved = resolveLandingFolder(projectPath);
  if (!resolved.ok) {
    return { errors: resolved.errors, status: "failed" };
  }
  const { landingFolder } = resolved;
  const contents = fs.readdirSync(landingFolder);

  const filteredContents = contents.filter((item) => !ignoredFiles.includes(item));

  const hasRequiredFile = requiredFiles.some((file) => filteredContents.includes(file));
  if (!hasRequiredFile) {
    errors.push("В папке лендинга отсутствуют файлы index.html или index.php");
  }

  const requiredFolderFound = requiredFolders.some((folder) =>
    filteredContents.includes(folder)
  );
  if (!requiredFolderFound) {
    errors.push("В папке лендинга отсутствуют папки img/images или css/styles");
  }

  for (const folder of [...requiredFolders, ...optionalFolders]) {
    const actualFolder = filteredContents.find((item) => item === folder);
    if (actualFolder) {
      const folderPath = path.join(landingFolder, actualFolder);
      const folderContents = fs.readdirSync(folderPath);

      const validFiles = folderContents.filter((file) => !ignoredFiles.includes(file));
      let validExtensions = allowedExtensions[folder] || [];
      // В img/images часто лежит favicon.ico / favicon.png — те же расширения, что для фавикона в корне
      if (folder === "img" || folder === "images") {
        validExtensions = [...new Set([...validExtensions, ...allowedExtensions.favicon])];
      }

      const invalidFiles = validFiles.filter((file) => {
        const ext = path.extname(file).toLowerCase();
        return !validExtensions.includes(ext);
      });

      if (invalidFiles.length > 0) {
        errors.push(
          `В папке ${folder} обнаружены файлы с неподходящими расширениями: ${invalidFiles.join(
            ", "
          )}`
        );
      }
    }
  }

  // Проверка на фавикон в корне и допустимых папках
  const faviconPaths = ["", "img", "images"];
  const faviconFound = faviconPaths.some((folder) => {
    const folderPath = folder ? path.join(landingFolder, folder) : landingFolder;
    if (fs.existsSync(folderPath)) {
      const folderContents = fs.readdirSync(folderPath);
      return folderContents.some((file) => {
        const ext = path.extname(file).toLowerCase();
        return allowedExtensions.favicon.includes(ext);
      });
    }
    return false;
  });

  if (!faviconFound) {
    errors.push("Фавикон отсутствует в корне или в папках img/images.");
  }

  const allowedContents = [
    ...requiredFiles,
    ...requiredFolders,
    ...optionalFolders,
    ...filteredContents.filter((file) => {
      const ext = path.extname(file).toLowerCase();
      return allowedExtensions.favicon.includes(ext); // Разрешение для фавиконов
    }),
  ];

  const extraFilesOrFolders = filteredContents.filter(
    (item) => !allowedContents.includes(item) && !ignoredFiles.includes(item)
  );

  if (extraFilesOrFolders.length > 0) {
    errors.push(
      `В корне папки лендинга обнаружены лишние файлы или папки: ${extraFilesOrFolders.join(", ")}`
    );
  }

  return { errors, status: errors.length === 0 ? "passed" : "failed" };
}

module.exports = checkStructure;
