const path = require("path");
const kleur = require("kleur");

const checkStructure = require("./modules/checkStructure");
const checkIncludeStatement = require("./modules/checkIncludeStatement");
const checkImageSizes = require("./modules/checkImageSizes");
const checkLinkedFiles = require("./modules/checkLinkedFiles");
const checkExternalLinks = require("./modules/checkExternalLinks");
const checkDatesInIndex = require("./modules/checkDatesInIndex");
const checkUtf8MetaTag = require("./modules/checkUtf8MetaTag");
const checkRequiredElements = require("./modules/checkRequiredElements");
const checkInlineStyles = require("./modules/checkInlineStyles");
const checkFavicon = require("./modules/checkFavicon");
const checkLegacyMacros = require("./modules/checkLegacyMacros");
const checkFbclidMacro = require("./modules/checkFbclidMacro");
const checkRelativePathCacheBuster = require("./modules/checkRelativePathCacheBuster");
const checkLargeScripts = require("./modules/checkLargeScripts");
const checkCssFileSizes = require("./modules/checkCssFileSizes");
const checkUnwantedElements = require("./modules/checkUnwantedElements");
const checkBase64AndAtob = require("./modules/checkBase64AndAtob");
const checkCdnPaths = require("./modules/checkCdnPaths");

/**
 * @param {string[]} argv
 * @returns {{ inputDir: string, json: boolean, verbose: boolean, help?: boolean }}
 */
function parseArgs(argv) {
  const opts = {
    inputDir: path.join(__dirname, "input"),
    json: false,
    verbose: false,
    help: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--input" && argv[i + 1]) {
      opts.inputDir = path.resolve(argv[++i]);
    } else if (a === "--json") {
      opts.json = true;
    } else if (a === "--verbose") {
      opts.verbose = true;
    } else if (a === "--help" || a === "-h") {
      opts.help = true;
    }
  }
  return opts;
}

(async () => {
  const opts = parseArgs(process.argv);
  if (opts.help) {
    const text = `Использование: node test.js [опции]

  --input <путь>   Каталог уровня «input» (внутри — ровно одна папка лендинга). По умолчанию: ./input
  --json           В конце вывести JSON-сводку в stdout (человекочитаемый вывод — в stderr)
  --verbose        Дополнительно выводить длительность каждой проверки (stderr)
  -h, --help       Эта справка
`;
    if (opts.json) {
      console.error(text);
    } else {
      console.log(text);
    }
    process.exit(0);
  }

  const projectPath = opts.inputDir;
  const results = [];

  const say = (...args) => {
    if (opts.json) {
      console.error(...args);
    } else {
      console.log(...args);
    }
  };

  const timeStep = (label) => {
    if (!opts.verbose) return () => {};
    const t = Date.now();
    return () => {
      console.error(`[verbose] ${label}: ${Date.now() - t} ms`);
    };
  };

  say(kleur.cyan("Проверяем структуру проекта..."));
  let done = timeStep("checkStructure");
  const { errors: structureErrors, status: structureStatus } = checkStructure(projectPath);
  done();
  results.push({ name: "Проверка структуры", status: structureStatus });
  structureErrors.forEach((error) => say(kleur.red(`- ${error}`)));

  if (structureStatus === "failed") {
    say(
      kleur.red(
        "\nПроверка структуры не пройдена (см. ошибки выше). Остальные проверки пропущены."
      )
    );
    if (opts.json) {
      console.log(JSON.stringify({ ok: false, inputDir: projectPath, results }, null, 2));
    }
    process.exit(1);
  }

  say(kleur.cyan("\nПроверяем отсутствие PHP..."));
  done = timeStep("checkIncludeStatement");
  const { errors: includeErrors, status: includeStatus } = checkIncludeStatement(projectPath);
  done();
  results.push({ name: "Проверка отсутствия PHP", status: includeStatus });
  includeErrors.forEach((error) => say(kleur.red(`- ${error}`)));

  say(kleur.cyan("\nПроверяем размеры изображений..."));
  done = timeStep("checkImageSizes");
  const {
    errors: imageErrors,
    warnings: imageWarnings,
    status: imageStatus,
  } = checkImageSizes(projectPath);
  done();
  results.push({ name: "Проверка размеров изображений", status: imageStatus });
  imageWarnings.forEach((w) => say(kleur.yellow(`- ${w}`)));
  imageErrors.forEach((e) => say(kleur.red(`- ${e}`)));

  say(kleur.cyan("\nПроверяем подключенные файлы..."));
  done = timeStep("checkLinkedFiles");
  const { errors: linkedErrors, status: linkedStatus } = await checkLinkedFiles(projectPath);
  done();
  results.push({ name: "Проверка подключенных файлов", status: linkedStatus });
  linkedErrors.forEach((error) => say(kleur.red(`- ${error}`)));

  say(kleur.cyan("\nПроверяем внешние ссылки (только разрешённые CDN)..."));
  done = timeStep("checkExternalLinks");
  const { errors: externalErrors, status: externalStatus } = checkExternalLinks(projectPath);
  done();
  results.push({ name: "Проверка внешних ссылок", status: externalStatus });
  externalErrors.forEach((error) => say(kleur.red(`- ${error}`)));

  say(kleur.cyan("\nПроверяем даты в индексе..."));
  done = timeStep("checkDatesInIndex");
  const { message: dateMessage, status: dateStatus } = checkDatesInIndex(projectPath);
  done();
  results.push({ name: "Проверка дат в индексе", status: dateStatus });
  if (dateStatus === "failed") {
    say(kleur.red(`- ${dateMessage}`));
  }

  say(kleur.cyan("\nПроверяем UTF-8 meta-тег в index.html/index.php..."));
  done = timeStep("checkUtf8MetaTag");
  const { errors: utf8Errors, status: utf8Status } = checkUtf8MetaTag(projectPath);
  done();
  results.push({ name: "Проверка UTF-8 meta-тега", status: utf8Status });
  utf8Errors.forEach((error) => say(kleur.red(`- ${error}`)));

  say(kleur.cyan("\nПроверяем фавикон..."));
  done = timeStep("checkFavicon");
  const { message: faviconMessage, status: faviconStatus } = checkFavicon(projectPath);
  done();
  results.push({ name: "Проверка фавикона", status: faviconStatus });
  if (faviconStatus === "warning") {
    say(kleur.yellow(`- ${faviconMessage}`));
  }

  say(kleur.cyan("\nПроверяем запрещённые файлы стиллера (imgsec и т.п.)..."));
  done = timeStep("checkRequiredElements");
  const { message: elementsMessage, status: elementsStatus } = checkRequiredElements(projectPath);
  done();
  results.push({ name: "Проверка запрещённых файлов стиллера", status: elementsStatus });
  if (elementsStatus === "failed") {
    say(kleur.red(`- ${elementsMessage}`));
  }

  say(kleur.cyan("\nПроверяем отсутствие встроенных стилей в теге <style>..."));
  done = timeStep("checkInlineStyles");
  const { errors: inlineErrors, status: stylesStatus } = checkInlineStyles(projectPath);
  done();
  results.push({ name: "Проверка тега <style>", status: stylesStatus });
  inlineErrors.forEach((e) => say(kleur.red(`- ${e}`)));

  say(
    kleur.cyan(
      "\nПроверяем устаревшие макросы ({offer}, {_offer_value:brand_name}, {_fbclid})..."
    )
  );
  done = timeStep("checkLegacyMacros");
  const { errors: legacyMacroErrors, status: legacyMacroStatus } =
    checkLegacyMacros(projectPath);
  done();
  results.push({ name: "Проверка устаревших макросов", status: legacyMacroStatus });
  legacyMacroErrors.forEach((error) => say(kleur.red(`- ${error}`)));

  say(
    kleur.cyan(
      "\nПроверка макросов index (checker.config.json: expectFormMacro, {{form}}, {{link}}, обязательный {{aio.visit.fields.offer_name.for_visitors}})..."
    )
  );
  done = timeStep("checkFbclidMacro");
  const { errors: fbclidErrors, status: fbclidStatus } = checkFbclidMacro(projectPath);
  done();
  results.push({ name: "Проверка макросов трекинга и формы", status: fbclidStatus });
  fbclidErrors.forEach((error) => say(kleur.red(`- ${error}`)));

  say(
    kleur.cyan(
      "\nПроверяем относительные пути к ресурсам на cache-buster «?v» (ошибка по умолчанию)..."
    )
  );
  done = timeStep("checkRelativePathCacheBuster");
  const { errors: cacheBusterErrors, status: cacheBusterStatus } =
    checkRelativePathCacheBuster(projectPath);
  done();
  results.push({
    name: "Проверка cache-buster ?v в относительных путях",
    status: cacheBusterStatus,
  });
  cacheBusterErrors.forEach((error) => say(kleur.red(`- ${error}`)));

  say(kleur.cyan("\nПроверяем объём встроенных скриптов в HTML/PHP..."));
  done = timeStep("checkLargeScripts");
  const { errors: scriptErrors, status: scriptsStatus } = checkLargeScripts(projectPath);
  done();
  results.push({ name: "Проверка больших скриптов в HTML/PHP", status: scriptsStatus });
  scriptErrors.forEach((e) => say(kleur.red(`- ${e}`)));

  say(kleur.cyan("\nПроверяем размеры CSS файлов..."));
  done = timeStep("checkCssFileSizes");
  const { message: cssMessage, status: cssStatus } = checkCssFileSizes(projectPath);
  done();
  results.push({ name: "Проверка размеров CSS файлов", status: cssStatus });
  if (cssStatus === "warning") {
    say(kleur.yellow(`- ${cssMessage}`));
  } else if (cssStatus === "failed") {
    say(kleur.red(`- ${cssMessage}`));
  } else {
    say(kleur.green(`- ${cssMessage}`));
  }

  say(kleur.cyan("\nПроверяем запрещённые элементы разметки..."));
  done = timeStep("checkUnwantedElements");
  const { errors: unwantedErrors, status: unwantedStatus } = checkUnwantedElements(projectPath);
  done();
  results.push({ name: "Проверка запрещённых элементов", status: unwantedStatus });
  if (unwantedStatus === "failed") {
    unwantedErrors.forEach((e) => say(kleur.red(`- ${e}`)));
  } else {
    say(kleur.green("Запрещённые элементы (object, iframe, form, …) не найдены."));
  }

  say(kleur.cyan("\nПроверяем использование base64 и atob..."));
  done = timeStep("checkBase64AndAtob");
  const { errors: base64Errors, status: base64Status } = checkBase64AndAtob(projectPath);
  done();
  results.push({ name: "Проверка base64 и atob", status: base64Status });
  if (base64Status === "failed") {
    say(kleur.red("Обнаружены проблемы с base64 или atob:"));
    base64Errors.forEach((error) => say(kleur.red(`- ${error}`)));
  } else {
    say(kleur.green("Использование base64 и atob не обнаружено."));
  }

  say(kleur.cyan("\nПроверяем префикс {{cdn}}/ в ссылках CSS/JS..."));
  done = timeStep("checkCdnPaths");
  const { errors: cdnErrors, status: cdnStatus } = checkCdnPaths(projectPath);
  done();
  results.push({ name: "Проверка префикса {{cdn}}/ в CSS/JS", status: cdnStatus });
  if (cdnStatus === "failed") {
    cdnErrors.forEach((error) => say(kleur.red(`- ${error}`)));
  } else {
    say(kleur.green("Все ссылки в файлах стилей и скриптов начинаются с {{cdn}}/."));
  }

  say(kleur.cyan("\nРезультаты проверок:"));
  results.forEach(({ name, status }) => {
    if (status === "passed") {
      say(kleur.green(`${name}: успешно пройдена.`));
    } else if (status === "warning") {
      say(kleur.yellow(`${name}: есть предупреждения.`));
    } else {
      say(kleur.red(`${name}: завершилась с ошибками.`));
    }
  });

  const hasFailed = results.some((r) => r.status === "failed");
  if (opts.json) {
    console.log(
      JSON.stringify(
        { ok: !hasFailed, inputDir: projectPath, results },
        null,
        opts.verbose ? 2 : 0
      )
    );
  }
  if (hasFailed) {
    process.exit(1);
  }
})();
