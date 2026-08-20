# SpyOwlUnified

Самодостаточный каталог с **Docker**-образом и Node.js-приложением **landing-processor** (`package.json`): распаковка MHTML/ZIP/папки со SpyOwl-лендингом, пошаговый пайплайн очистки и оптимизации, опциональный **Lighthouse**, отчёт в **`./output/README.md`**. Родительские репозитории не нужны.

## Назначение

Инструмент готовит статический лендинг в **`./output/<имя-проекта>/`**: удаляет трекинг и лишние скрипты по blacklist, при необходимости тянет внешние ресурсы локально, нормализует структуру папок, применяет макросы, конвертирует медиа (Sharp / ffmpeg), собирает и минифицирует HTML/CSS/JS, добавляет resource hints, режет неиспользуемые файлы, опционально строит отчёты Lighthouse. Перед изменениями создаётся снимок **`Original_<имя-проекта>/`** в `output/`.

На каждом запуске **`unpack`** очищает **весь** каталог `output/` и заново собирает результат (предсказуемое поведение).

## Вход и выход

- **`./input`**: один `.mhtml`/`.mht` (Chrome «Save as MHTML», приоритет над ZIP; берётся новейший при нескольких), один `.zip` (берётся новейший при нескольких), распакованная папка с `index.html`, или вложенная папка с лендингом — см. разрешение источника в шаге `unpack` в исходнике `src/steps/01-unpack.js`.
- **`./output`**: обработанный лендинг, **`README.md`** с человекочитаемым отчётом и машиночитаемым KPI в HTML-комментарии в конце файла (см. [Отчёт и CI](#отчёт-и-ci)).
- Имя папки проекта: **`--project-name`** или имя MHTML/ZIP / вложенной папки / базовое имя `input` — см. `deriveProjectName` в `01-unpack.js`.

В контейнере пути по умолчанию: `/app/input` (только чтение), `/app/output` (запись), конфиг **`/app-config`** — задаются переменными `LANDING_PROCESSOR_*` (см. [Переменные окружения](#переменные-окружения)).

## Требования

- **Docker** (для сборки образов и запуска по `docker-compose.yml`): процессор на базе **Node 20**, отдельный образ Lighthouse на **Node 22** + глобальный CLI `lighthouse` и `serve`.
- **Node.js ≥ 20** для локального запуска без Docker (`package.json` → `engines`).
- **Chromium/Chrome** на машине, если вы включаете шаг Lighthouse в пайплайне (`--lighthouse`): в Docker он уже установлен (`PUPPETEER_EXECUTABLE_PATH` / `CHROME_PATH`).

## Справочник команд / Command reference

Ниже — все пользовательские способы запуска функциональности репозитория: локальный Node, `npm`-скрипты корня, Docker-сервисы, вспомогательные compose-файлы, утилиты в `scripts/`, отдельный пакет `tools/aio-checker` и тесты. Подробные пояснения по флагам CLI и шагам пайплайна см. ниже в разделах [Сборка и запуск (Docker)](#сборка-и-запуск-docker), [CLI: режимы и флаги](#cli-режимы-и-флаги) и [Пайплайн](#пайплайн-шаги-по-порядку-order).

### Локальный Node (`landing-processor`)

| Команда | Что запускает | Артефакт / примечание |
|---------|----------------|------------------------|
| `node ./src/cli.js [опции]` | Точка входа CLI (`commander`), см. `--help` | `./output/<проект>/`, `./output/README.md` |
| `npx landing-processor [опции]` | То же, если пакет установлен / через `npm link` (`package.json` → `bin`) | Как выше |
| `node ./src/cli.js --help` / `-V`, `--version` | Справка и версия из корневого `package.json` | stdout |

Разрешение путей `--input` / `--output` / `--work-dir` и переменные `LANDING_PROCESSOR_*` — в [Порядок разрешения путей](#порядок-разрешения-путей-srcclijs).

### npm-скрипты (корень репозитория)

| Скрипт | Команда | Назначение |
|--------|---------|------------|
| `npm test` | `vitest run` | Однократный прогон unit-тестов Vitest |
| `npm run test:watch` | `vitest` | Тесты в watch-режиме |
| `npm run check-kpi` | `node ./scripts/check-report-kpi.mjs` | Проверка KPI в trailer отчёта (по умолчанию `./output/README.md`) |

Отдельного npm-скрипта для coverage в корне **нет**; при необходимости: `npx vitest run --coverage` (в `devDependencies`: `@vitest/coverage-v8`).

### Docker: сервис `processor`

| Поле | Значение |
|------|----------|
| **Сборка** | `docker compose build processor` (или `docker compose build`) |
| **Запуск** | `docker compose run --rm processor [доп. аргументы CLI]` |
| **Образ** | `spyowl-unified:local` (`Dockerfile`, контекст `.`) |
| **Точка входа** | `tini` → `node /app/src/cli.js` |
| **CMD по умолчанию** | `--input /app/input --output /app/output` (режим `process-spyowl`, если не переопределить) |
| **Тома** | `./input` → `/app/input` (**ro**), `./output` → `/app/output` (**rw**), `./app-config` → `/app-config` (**ro**) |
| **Переменные в compose** | `LANDING_PROCESSOR_MINIFY_JS=1`, `LANDING_PROCESSOR_LIGHTHOUSE_THROTTLING=mobile`, `LANDING_PROCESSOR_LIGHTHOUSE_GZIP=1` (остальное см. `Dockerfile` и [Переменные окружения](#переменные-окружения)) |

Примеры аргументов после имени сервиса: `--lighthouse`, `--mode lighthouse-only`, `--help`.

### Docker: сервис `lighthouse`

| Поле | Значение |
|------|----------|
| **Сборка** | `docker compose build lighthouse` |
| **Запуск** | `docker compose run --rm lighthouse` |
| **Образ** | `spyowl-lighthouse:local` (`Dockerfile.lighthouse`) |
| **ENTRYPOINT** | `/usr/local/bin/lighthouse-entrypoint.sh` (копия из `./docker/lighthouse-entrypoint.sh`) |
| **Том** | `./output` → `/lighthouse-output` (**rw**) — отчёты в `./output/lighthouse/` |
| **Переменные** | `PROJECT_NAME` (опц., из `.env` рядом с compose); в entrypoint: `LIGHTHOUSE_OUTPUT_ROOT` (по умолчанию `/lighthouse-output` = хост `./output`), `LIGHTHOUSE_SERVE_PORT` (по умолчанию **8765**), `CHROME_PATH` (в образе `/usr/bin/chromium`) |

Отчёты: `lighthouse-report-mobile-<PROJECT>.html`, `lighthouse-report-desktop-<PROJECT>.html` в `./output/lighthouse/`. Логика выбора проекта (пропуск `Original*`, однозначность) — в `docker/lighthouse-entrypoint.sh`.

### Docker: сервис `aio-check`

| Поле | Значение |
|------|----------|
| **Сборка** | `docker compose build aio-check` |
| **Запуск** | `docker compose run --rm aio-check` или `docker compose run --rm aio-check -- --json` (аргументы после `--` уходят в `node test.js`) |
| **Образ** | `spyowl-check:local` (`Dockerfile.check`) |
| **ENTRYPOINT** | `/usr/local/bin/aio-checker-entrypoint.sh` (`./docker/aio-checker-entrypoint.sh`) |
| **Рабочий каталог** | `/app/tools/aio-checker` |
| **Тома** | `./config` → `/spyowl-config` (**ro**), `./output` → `/lighthouse-output` (**ro**) |
| **Переменные** | `PROJECT_NAME`, `LIGHTHOUSE_OUTPUT_ROOT` (по умолчанию `/lighthouse-output`), **`SPYOWL_CONFIG_ROOT`** (по умолчанию `/spyowl-config` — тот же путь, что монт с `./config`), **`CHECK_REQUIRE_CHECKER_CONFIG`** (`0`/`1`) |

**Приоритет `checker.config.json` (важно):** entrypoint сначала ищет **`${SPYOWL_CONFIG_ROOT}/checker.config.json`** (на хосте удобно держать **`./config/checker.config.json`**), иначе **`${LIGHTHOUSE_OUTPUT_ROOT}/checker.config.json`** (legacy: **`./output/checker.config.json`**). Если задано `CHECK_REQUIRE_CHECKER_CONFIG=1`, отсутствие файла по обоим путям — **ошибка** (exit 4). При отсутствии файла и `CHECK_REQUIRE_CHECKER_CONFIG≠1` чекер стартует с upstream-дефолтами (в лог пишется предупреждение).

### Docker: сервис `viewer` (Compilator live reload)

| Поле | Значение |
|------|----------|
| **Сборка** | `docker compose build viewer` — исходники Compilator уже в этом репозитории: **`./vendor/compilator`**. |
| **Запуск** | `docker compose run --rm --service-ports viewer` — флаг **`--service-ports`** нужен, чтобы опубликовать `ports:` из compose (иначе порт на хост не откроется у `docker compose run` в Compose v2). |
| **Образ** | `spyowl-viewer:local` (`Dockerfile.viewer`) |
| **ENTRYPOINT** | `/usr/bin/tini -- /usr/local/bin/viewer-entrypoint.sh` (`./docker/viewer-entrypoint.sh`) → `node server.mjs` в **`/compilator`** (вендор из образа или bind-mount override в профиле **`viewer-dev`**) |
| **Тома (`viewer`)** | `./output` → `/lighthouse-output` (**rw**); **`./config-viewer`** → `/spyowl-viewer-config` (**ro**). Тома **`/compilator`** нет — дерево Compilator уже внутри образа. |
| **Профиль `viewer-dev`** | `docker compose --profile viewer-dev run --rm --service-ports viewer-dev` — те же порты/переменные, плюс **`${COMPILATOR_ROOT:-D:/WORK_EPC/TeamLeader/Compilator}:/compilator:rw`** (локальная копия Compilator перекрывает содержимое образа; задайте **`COMPILATOR_ROOT`**, если путь другой). |
| **Переменные** | `PROJECT_NAME`, `LIGHTHOUSE_OUTPUT_ROOT`; **`VIEWER_PORT`** на хосте мапится в **`PORT`** внутри контейнера (по умолчанию **3001**); `HOST=0.0.0.0`; **`SPYOWL_VIEWER_CONFIG_ROOT`** (по умолчанию `/spyowl-viewer-config`); **`CHOKIDAR_USE_POLLING`** (в compose по умолчанию `1` — удобно для Docker Desktop / томов) |

URL: **`http://127.0.0.1:${VIEWER_PORT:-3001}/`**. Содержимое `./config-viewer` описано в [`config-viewer/README.txt`](config-viewer/README.txt). Если **`node_modules`** в **`/compilator`** отсутствует (например пустой bind-mount в **`viewer-dev`**), entrypoint выполнит **`npm ci`** / **`npm install`** с флагами **`--omit=dev`**.

Остановка `docker compose run --rm --service-ports viewer` по **Ctrl+C** теперь обычно корректная (PID1 = `tini` в образе). Если терминал всё же завис, удалите run-контейнер принудительно: `docker rm -f <viewer-run-container>`.

#### Образ viewer: переносимая сборка (Compilator внутри образа)

Чтобы **`docker compose run … viewer`** не требовал монтировать хостовый **`COMPILATOR_ROOT`**, при **`docker compose build viewer`** в образ копируется вендор **`./vendor/compilator`** и выполняется **`npm ci --omit=dev`** в **`/compilator`**.

1. Убедитесь, что в репозитории есть актуальный вендор: **`./vendor/compilator`** (в нём минимум `package.json` и `server.mjs`).
2. Выполните **`docker compose build viewer`**, затем **`docker compose run --rm --service-ports viewer`** как обычно.

**Перенос образа на другую машину без исходников Compilator на хосте:** после сборки **`docker save spyowl-viewer:local -o spyowl-viewer.tar`**, на целевой машине **`docker load -i spyowl-viewer.tar`**, затем **`docker compose run`** (или **`docker run`**) с теми же монтами **`./output`** и **`./config-viewer`**, что описаны в compose.

**Локальная разработка Compilator:** профиль **`viewer-dev`** и переменная **`COMPILATOR_ROOT`** (путь к клону на хосте, в стиле `D:/path/Compilator`; в compose есть fallback для Windows — см. колонку **«Профиль `viewer-dev`»** в таблице выше).

### Nginx «как в проде» (gzip, кэш)

```bash
docker compose -f ./docker-compose.yml -f ./docker-compose.lighthouse-prodlike.yml up nginx
```

| Сервис | Образ | Тома / порты |
|--------|-------|--------------|
| `nginx` | `nginx:alpine` | `./output` → `/usr/share/nginx/html` (**ro**), `./templates/nginx-lighthouse.conf` → `/etc/nginx/conf.d/default.conf` (**ro**); порт **8080:80** |

Пример URL: `http://localhost:8080/<имя-папки-проекта>/index.html`.

### Альтернативный шаблон compose (`templates/docker-compose.user.yml`)

Назначение — **пример** для потребителя образа `landing-processor` (не дублирует сервисы lighthouse / aio-check / viewer из корневого `docker-compose.yml`).

| Поле | Значение |
|------|----------|
| **Сервис** | `processor` |
| **Образ** | `landing-processor:${IMAGE_TAG:-latest}` (сборка: `docker build -t landing-processor:latest .` в корне репо) |
| **Тома** | `${INPUT_DIR:-./input}` → `/app/input` (**ro**), `${OUTPUT_DIR:-./output}` → `/app/output` |
| **Команда** | явный список: `--input /app/input --output /app/output` |
| **Переменные** | пример `LOG_LEVEL: info`; опционально раскомментировать `user:` для UID/GID на Linux |

### Скрипты каталога scripts

| Файл | Вызов | Аргументы / поведение |
|------|--------|------------------------|
| `check-report-kpi.mjs` | `node ./scripts/check-report-kpi.mjs [путь]` | Первый позиционный аргумент — путь к `README.md` с trailer `<!-- spyowl-report:v1:… -->`; по умолчанию `./output/README.md` относительно **текущего каталога**. Exit **1**, если `kpi.pass === false` или файл/формат невалидны. |
| `docker-semver-tags.mjs` | `node ./scripts/docker-semver-tags.mjs` | Опции: **`--version <semver>`** (строго `MAJOR.MINOR.PATCH`; по умолчанию версия из **`./package.json`** в CWD), **`--image <name>`** (по умолчанию `landing-processor`). Печатает в stdout готовые команды `docker tag` / `docker push` и `export IMAGE_TAG=…`. |

### Пакет `tools/aio-checker` (отдельный каталог)

Команды npm **выполняются из `./tools/aio-checker`**, не из корня репозитория (если не указано иное).

| Скрипт | Команда |
|--------|---------|
| `npm run check` | `node test.js` |
| `npm test` | `node --test` по файлам в `./tests/*.test.js` |
| `npm run lint` | `eslint .` |
| `npm run format` | `prettier --write "**/*.{js,cjs,json}"` |

В Docker-сервисе **`aio-check`** entrypoint вызывает `node …/test.js --input <временная-обёртка>`; это тот же чекер, что и `npm run check`, но с подготовленным деревом под контракт AIO.

### Тесты (корень репозитория)

- **Запуск:** `npm test` / `npm run test:watch` (см. выше).
- **Расположение файлов `*.test.js`:** в основном `./src/steps/`, `./src/utils/` (в т.ч. `minify-error`, `sharp-decode`, …), `./src/config/`; дополнительно тесты aio-checker лежат в `./tools/aio-checker/tests/` (для них — `npm test` **из** `./tools/aio-checker`).
- **Покрытие:** отдельного npm-скрипта `coverage` в корне нет; при необходимости: `npx vitest run --coverage` (зависимость `@vitest/coverage-v8`).

### Соответствие `--mode` и `src/commands/*.js`

| `--mode` | Модуль | Цепочка шагов (кратко) |
|----------|--------|-------------------------|
| `process-spyowl` (по умолчанию) | `src/commands/process-spyowl.js` | Полный пайплайн (см. таблицу [Пайплайн](#пайплайн-шаги-по-порядку-order)) |
| `clean` | `src/commands/clean.js` | `unpack` → `clean` → `finalize` |
| `inject` | `src/commands/inject.js` | `unpack` → `inject` → `finalize` |
| `macros` | `src/commands/macros.js` | `unpack` → `macros` → `finalize` |
| `minify` | `src/commands/minify.js` | `unpack` → `minify` → `finalize` |
| `doctor` | `src/commands/doctor.js` | Диагностика окружения и `loadConfig` без пайплайна обработки |
| `lighthouse-only` | `src/commands/lighthouse-only.js` | `unpack` → `lighthouse` (принудительно вкл.) → `finalize` |

### CI

В репозитории **нет** каталога `.github/workflows` с workflow-файлами: готового GitHub Actions CI здесь не задокументировано. Проверку отчёта для своего CI можно строить вокруг `npm run check-kpi` / `node ./scripts/check-report-kpi.mjs`.

---

## Сборка и запуск (Docker)

Рабочая директория — корень репозитория (рядом `./docker-compose.yml`, `./input/`, `./output/`). Сводные таблицы по сервисам и образам: [Справочник команд](#справочник-команд--command-reference).

```bash
cd SpyOwlUnified
docker compose build
docker compose run --rm processor
```

Перед первым запуском создайте `input` и `output` (пустые или с данными).

Сервис **`processor`** в `docker-compose.yml`:

- монтирует **`./app-config`** → `/app-config` (в репозитории сейчас только **`app-config/media.json`**, по умолчанию без responsive-вариантов);
- задаёт **`LANDING_PROCESSOR_MINIFY_JS=1`**, **`LANDING_PROCESSOR_LIGHTHOUSE_THROTTLING=mobile`**, **`LANDING_PROCESSOR_LIGHTHOUSE_GZIP=1`** (см. описание переменных ниже).

Дополнительные флаги CLI передаются в конец команды:

```bash
docker compose run --rm processor --lighthouse
docker compose run --rm processor --mode lighthouse-only
```

Справка CLI внутри контейнера совпадает с локальной:

```bash
docker compose run --rm processor --help
```

Образ по умолчанию: **`spyowl-unified:local`**. Точка входа: **`tini` → `node /app/src/cli.js`**; `CMD`: `--input /app/input --output /app/output` (полный режим `process-spyowl`).

### Образ только Lighthouse (`Dockerfile.lighthouse`)

Сервис **`lighthouse`** в том же `docker-compose.yml` поднимает отдельный контейнер: раздаёт **`./output/<проект>/`** через `serve`, пишет HTML-отчёты в **`./output/lighthouse/`**.

```bash
docker compose run --rm lighthouse
```

- Каталог с отчётами внутри контейнера: **`LIGHTHOUSE_OUTPUT_ROOT`** (по умолчанию `/lighthouse-output` → на хосте это `./output`).
- Выбор проекта: переменная **`PROJECT_NAME`** (удобно задать в `.env` рядом с compose). Если не задана, скрипт `docker/lighthouse-entrypoint.sh` перебирает подкаталоги `./output` с `index.html`, **пропускает** имена, содержащие **`Original`** (без учёта регистра); при 0 или нескольких кандидатах — ошибка с подсказкой задать `PROJECT_NAME`.
- Порт локального сервера для прогона: **`LIGHTHOUSE_SERVE_PORT`** (по умолчанию **8765**).

Имена отчётов: `lighthouse-report-mobile-<PROJECT>.html` и `lighthouse-report-desktop-<PROJECT>.html` в `output/lighthouse/`.

### AIO-Checker (`Dockerfile.check`, сервис **`aio-check`**)

Статический чекер лендинга (**`tools/aio-checker`**, Puppeteer) запускается на **том же каталоге `./output/<проект>/`**, что и Lighthouse: тот же монт `./output` → **`LIGHTHOUSE_OUTPUT_ROOT`** (по умолчанию `/lighthouse-output`) и те же правила выбора **`PROJECT_NAME`** (если не задан — авто-один проект с `index.html`, без `Original` в имени папки).

```bash
docker compose run --rm aio-check
docker compose run --rm aio-check -- --json
```

Внутри контейнер строит временную обёртку с **одной** подпапкой-ссылкой на выбранный сайт — это нужно из‑за контракта AIO («ровно одна вложенная папка с лендингом»), тогда как у обработанного SpyOwl-сайта в корне лежит `index.html` и несколько папок (`css`, `js`, …).

**Конфиг чекера:** см. [Справочник команд → Docker: `aio-check`](#docker-сервис-aio-check) — приоритет **`./config/checker.config.json`** (через `SPYOWL_CONFIG_ROOT`) над legacy **`./output/checker.config.json`**; **`CHECK_REQUIRE_CHECKER_CONFIG=1`** требует наличия файла по одному из путей.

### Viewer: Compilator live reload (`Dockerfile.viewer`, сервис **`viewer`**)

Локальный предпросмотр обработанного сайта через **Compilator** (`server.mjs`) в **`/compilator`**: по умолчанию используется вендор **`./vendor/compilator`**, запечённый в образ; при разработке можно перекрыть его bind-mount'ом через профиль **`viewer-dev`**. Полная таблица — [Справочник команд → Docker: `viewer`](#docker-сервис-viewer-compilator-live-reload).

```bash
docker compose build viewer
docker compose run --rm --service-ports viewer
```

Без **`--service-ports`** порт из `docker-compose.yml` на хост не публикуется. Для правок Compilator на хосте: **`docker compose --profile viewer-dev run --rm --service-ports viewer-dev`** и **`COMPILATOR_ROOT`** в **`.env`**.

Ctrl+C для `viewer` должен завершать контейнер штатно (инициализация через `tini` в `Dockerfile.viewer`); если нет — выполните `docker rm -f <viewer-run-container>`.

### Nginx «как в проде» (gzip, кэш для hashed-assets)

```bash
docker compose -f ./docker-compose.yml -f ./docker-compose.lighthouse-prodlike.yml up nginx
```

Корень статики — **`./output`**, конфиг — **`templates/nginx-lighthouse.conf`**. Пример URL: **`http://localhost:8080/<имя-папки-проекта>/index.html`** (порт **8080**, см. комментарии в `docker-compose.lighthouse-prodlike.yml`).

## Установка без Docker

```bash
cd SpyOwlUnified
npm ci
node src/cli.js --input ./input --output ./output
```

Глобальный бинарь из `package.json`: **`landing-processor`** → `./src/cli.js` (`npm link` или `npx` из опубликованного пакета). Сводка команд: [Справочник команд](#справочник-команд--command-reference).

## npm-скрипты

Сводная таблица и смежные команды: [Справочник команд → npm-скрипты](#npm-скрипты-корень-репозитория).

| Скрипт | Команда |
|--------|---------|
| `npm test` | `vitest run` — unit-тесты |
| `npm run test:watch` | `vitest` — тесты в watch-режиме |
| `npm run check-kpi` | `node ./scripts/check-report-kpi.mjs` — проверка KPI в `output/README.md` для CI |

## CLI: режимы и флаги

Исполняемый файл: **`src/cli.js`**, имя команды в справке: **`landing-processor`**. Отдельных подкоманд нет: сценарий выбирается **`--mode`**. Справка синхронизирована с `node src/cli.js --help` (флаги ниже — из кода `src/cli.js`).

### `--mode`

| Значение | Что делает |
|----------|------------|
| `process-spyowl` | Полный пайплайн (шаги ниже), порядок по полю `order` в `src/pipeline/Pipeline.js`. |
| `clean` | `unpack` → `clean` → `finalize`. |
| `inject` | `unpack` → `inject` → `finalize`. |
| `macros` | `unpack` → `macros` → `finalize`. |
| `minify` | `unpack` → `minify` → `finalize`. |
| `doctor` | Диагностика окружения и загрузка конфига без пайплайна обработки. |
| `lighthouse-only` | `unpack` → **принудительно включённый** Lighthouse → `finalize` (в коде `src/commands/lighthouse-only.js` выставляются `lighthouse: true`, `skipLighthouse: false`). |

По умолчанию: **`process-spyowl`**.

### Глобальные опции (как в `--help`)

| Опция | Описание |
|-------|----------|
| `-V`, `--version` | Версия из `package.json`. |
| `--work-dir <path>` | Родительский каталог для `input/` и `output/` (по умолчанию в образе `/app`, иначе текущий каталог). |
| `--input <path>` | Каталог входа (ZIP или распакованный лендинг). |
| `--output <path>` | Каталог выхода и `README.md` отчёта. |
| `--mode <name>` | См. таблицу выше. |
| `--config <path>` | Один JSON с полным merge поверх слоёв (см. [Конфигурация](#конфигурация)). |
| `--blacklist <path>` | Путь к `blacklist.json`. |
| `--our-scripts <path>` | Путь к `our-scripts.html`. |
| `--macros <path>` | Путь к `macros.conf`. |
| `--inject-position <pos>` | `head-start` \| `head-end` \| `body-end` (по умолчанию `head-end`). |
| `--dry-run` | Шаги по возможности не пишут на диск. |
| `--strict-macros` | Падение при неразрешённых плейсхолдерах `{MACRO}` (`src/steps/04-macros.js`). |
| `--aggressive-dead-js` | Присутствует в CLI; в текущих шагах пайплайна **не используется** (удаление неиспользуемых JS настраивается через `blacklist.deadJs`, см. `src/config/defaults/blacklist.json`). |
| `--project-name <name>` | Переопределить имя папки проекта в `output/`. |
| `--skip-media` | Отключить шаги **`media`** и **`picture-to-img`** и ранний выход **`update-image-references`** (`isEnabled` в соответствующих шагах). |
| `--lighthouse` | Включить шаг Lighthouse (по умолчанию выкл.). |
| `--skip-lighthouse` | Отключить Lighthouse; если указаны оба с `--lighthouse`, **побеждает** `--skip-lighthouse`. |
| `--allow-no-sandbox-lighthouse` | Разрешить запуск Chromium с `--no-sandbox` (небезопасно); иначе при ошибке песочницы делается одна попытка с `--no-sandbox` без этого флага (`07-lighthouse.js`). |
| `--skip-fetch-external` | Не скачивать внешние ресурсы (шаг `fetch-external`). |
| `--skip-css-purge` | Отключить проход PurgeCSS при консолидации CSS (включая очистку CSS variables) (`055-css-consolidate.js`). |
| `--css-safelist <patterns>` | Запятая-separate regex для selector-safelist PurgeCSS. |
| `--css-vars-safelist <patterns>` | Запятая-separated список CSS variables (`--name`) и/или `/regex/` для variable-safelist PurgeCSS. |
| `--inject-our-scripts` | Включить инжект шаблона `our-scripts` (иначе шаг `inject` только логирует пропуск). Альтернатива: **`LANDING_PROCESSOR_INJECT=1`** или `true`. |
| `--link-rewrite <path>` | JSON правил для внешних `<a href>` → внутренние якоря. |
| `--minify-js` | Полная минификация JS через terser; иначе для JS — только снятие блочных `/* */`. Альтернатива: **`LANDING_PROCESSOR_MINIFY_JS=1`**. |
| `--no-strip-html-console-dumps` | Не применять паттерны «дампа HTML» из blacklist к inline-скриптам. |
| `--exit-codes <mode>` | `legacy` (по умолчанию) или `standard` — см. `src/errors/exit-codes.js`. |
| `--verbose` / `--quiet` / `--no-color` | Уровень логов и цвет. |

### Порядок разрешения путей (`src/cli.js`)

1. **`--input` / `--output`**
2. **`LANDING_PROCESSOR_INPUT_DIR` / `LANDING_PROCESSOR_OUTPUT_DIR`**
3. **`<workDir>/input`** и **`<workDir>/output`**, где `workDir`: **`--work-dir`**, иначе **`LANDING_PROCESSOR_WORK_DIR`**, иначе **`process.cwd()`** (в образе задано `/app`).

## Пайплайн: шаги по порядку (`order`)

Оркестратор сортирует шаги по числовому **`order`** (`src/pipeline/Pipeline.js`). Для **`process-spyowl`** регистрация в `src/commands/process-spyowl.js`; фактический порядок выполнения:

| `order` | Имя (файл) | Кратко |
|--------:|------------|--------|
| 10 | `unpack` (`01-unpack.js`) | Источник из `input/`, очистка `output/`, копирование/распаковка в `output/<проект>/`. |
| 15 | `backup-original` (`015-backup-original.js`) | Снимок `Original_<проект>/`. |
| 17 | `rename-to-index` (`017-rename-to-index.js`) | Главная HTML в корне → `index.html` при необходимости. |
| 20 | `clean` (`02-clean.js`) | Blacklist: внешние/инлайн скрипты, комментарии, трекинг-пиксели, «мёртвый» JS по `blacklist.deadJs`, и т.д. |
| 25 | `fetch-external` (`025-fetch-external.js`) | Загрузка внешних CSS/JS/шрифтов/картинок в локальные папки (отключается `--skip-fetch-external`). |
| 27 | `internalize-links` (`027-internalize-links.js`) | Внешние ссылки по правилам `link-rewrite.json`. |
| 28 | `strip-phone-lib` (`028-strip-phone-lib.js`) | Удаление хвостов intl-tel-input / смежных ассетов. |
| 30 | `inject` (`03-inject.js`) | Инжект `our-scripts` только при **`--inject-our-scripts`** или `LANDING_PROCESSOR_INJECT`. |
| 35 | `normalize` (`035-normalize.js`) | Раскладка ассетов по `css/`, `js/`, `images/`, `fonts/`, `video/`. |
| 40 | `macros` (`04-macros.js`) | Подстановка `{MACRO}` в html/css/js/mjs. |
| 45 | `extract-inline` (`045-extract-inline.js`) | Inline `<style>` / `<script>` → файлы, ссылки в HTML. |
| 47 | `fix-broken-refs` (`047-fix-broken-refs.js`) | Починка битых локальных ссылок на существующие файлы. |
| 49 | `html-image-attrs` (`049-html-image-attrs.js`) | Для первых **N** eager-картинок: `loading`/`fetchpriority`/`decoding`; **`width`/`height` с `<img>` снимаются`** (не задаются в выходном HTML). |
| 50 | `media` (`05-media.js`) | Конвертация растров/видео, карта переименований для шага 052 (пропуск при `--skip-media`). |
| 51 | `picture-to-img` (`051-responsive-srcset.js`) | Разворачивает legacy `<picture>` в один `<img src="…webp|avif">`, снимает `width`/`height`/`srcset` (пропуск при `--skip-media`); **не** создаёт `-w400`/`-w800`/`-w1200` и **не** задаёт `loading` (это шаг 49). |
| 52 | `update-image-references` (`052-update-image-references.js`) | Единая правка ссылок по `output/image-mapping.json`; шаг **отключён**, если `--skip-media` или в шаге `media` не было записей в `stats.media.images`. |
| 53 | `css-clean-fonts` (`053-css-clean-fonts.js`) | Чистка `@font-face`, вынос шрифтов, `font-display: swap`. |
| 54 | `extract-data-urls` (`054-extract-data-urls.js`) | Вынесение крупных `data:` URL в файлы. |
| 55 | `css-consolidate` (`055-css-consolidate.js`) | Сборка в `css/style.css`, опционально PurgeCSS (селекторы + неиспользуемые CSS variables). |
| 60 | `minify` (`06-minify.js`) | HTML/CSS/JS: минификация; JS без `--minify-js` — только комментарии. Ошибки минификации в лог попадают в **сжатом** виде (`summarizeMinifyError`). |
| 65 | `prune` (`065-prune.js`) | Удаление файлов, на которые нет ссылок из разрешённого графа. |
| 67 | `resource-hints` (`067-resource-hints.js`) | `preconnect`, LCP-preload по `resource-hints.json`. |
| 70 | `lighthouse` (`07-lighthouse.js`) | Локальный сервер, mobile+desktop, отчёты в `output/speed_test/` (вкл. только при флаге Lighthouse и не skip). |
| 80 | `finalize` (`08-finalize.js`) | **`output/README.md`**, сводка, KPI-комментарий. |

Замечания из кода:

- Шаг **`html-image-attrs` (49)** идёт **до** `media` (50) и `picture-to-img` (51). Он **снимает** `width`/`height` с каждой `<img>` и для eager-слотов выставляет `loading`/`fetchpriority`/`decoding`; шаг **51** после нормализации `src` **ещё раз снимает** `width`/`height`, чтобы в выходном HTML не оставались атрибуты размеров (в т.ч. из исходника).
- Если в HTML уже есть `<picture>` с ровно одним `<img>`, шаг **`picture-to-img`** **разворачивает** его в plain `<img>` и удаляет `<source>` — см. `051-responsive-srcset.js`.
- **`LANDING_PROCESSOR_LIGHTHOUSE_THROTTLING`**: значение **`mobile`** задаёт явный throttling (mobileSlow4G / desktopDense4G); иначе используются дефолты Lighthouse (`07-lighthouse.js`).
- **`LANDING_PROCESSOR_LIGHTHOUSE_GZIP`**: gzip-ответы встроенного статического сервера для Lighthouse при значениях `1` / `true`.

## Конфигурация

### Слои (`src/config/loader.js`)

1. Встроенные **`src/config/defaults/`** (JSON/HTML/conf).
2. Каталог конфигурации: **`LANDING_PROCESSOR_CONFIG_DIR`**, иначе **`/app-config`** (в Docker образе выставлено `/app-config` → монтирование `./app-config`).
3. Файл **`--config`** (объект JSON; ключи: `blacklist`, `htmlImageAttrs`, `ourScripts`, `macros`, `linkRewrite`, `injectPosition`, `media`, `resourceHints`, `cssPurge`; legacy: `cssSafelist`, `cssVariablesSafelist` — см. `applyFullConfigJson` в `loader.js`).
4. Явные пути **`--blacklist`**, **`--our-scripts`**, **`--macros`**, **`--link-rewrite`**, **`--inject-position`** — **наивысший** приоритет.

`deepMerge` поддерживает замену массивов объектом **`{ "$replace": [...] }`**.

### Файлы в `src/config/defaults/`

| Файл | Назначение |
|------|------------|
| `blacklist.json` | Политики скриптов, домены, паттерны inline/комментариев, `deadJs`, … |
| `html-image-attrs.json` | Лимиты eager-картинок, `decoding`, `fetchPriority`, … |
| `our-scripts.html` | Шаблон для инжекта (по умолчанию может быть пустым). |
| `macros.conf` | `KEY=VALUE` для `{KEY}` в контенте. |
| `link-rewrite.json` | `defaultAnchor`, `whitelist`, `keepHostnames`. |
| `media.json` | Пороги WebP/AVIF, `smallImageMaxBytes`, `preferAvif`, … |
| `resource-hints.json` | `preconnectOrigins`, `lcpPreload`. |
| `css-purge.json` | Настройки PurgeCSS safelist: `cssSafelist`, `cssVariablesSafelist`. |

### Репозиторий `app-config/`

Слой поверх defaults только для файлов, которые вы добавите. Сейчас в репозитории: **`app-config/media.json`**. Остальные имена совпадают с defaults (`blacklist.json`, `resource-hints.json`, …).

### `templates/`

| Файл | Зачем |
|------|-------|
| `blacklist.json` | Образец/копия структуры blacklist (дублирует смысл defaults; удобно копировать в `app-config`). |
| `docker-compose.user.yml` | Пример compose для потребителя образа `landing-processor` с переменными `INPUT_DIR` / `OUTPUT_DIR` / `IMAGE_TAG`. |
| `nginx-lighthouse.conf` | Конфиг для сервиса nginx в `docker-compose.lighthouse-prodlike.yml`. |

### Конфигурация aio-check и viewer (пути на хосте)

| Путь | Назначение |
|------|------------|
| `./config/checker.config.json` | Предпочтительный runtime-конфиг для **`docker compose … aio-check`** (читается из `SPYOWL_CONFIG_ROOT` внутри контейнера). |
| `./output/checker.config.json` | Legacy fallback, если в смонтированном `./config` нет `checker.config.json` (см. `docker/aio-checker-entrypoint.sh`). |
| `./config-viewer/` | Каталог для сервиса **`viewer`** (read-only mount); описание — [`config-viewer/README.txt`](config-viewer/README.txt). |

## Переменные окружения

### Процессор (Dockerfile / `src/cli.js` / шаги)

| Переменная | Где задаётся / читается |
|------------|-------------------------|
| `NODE_ENV` | В образе: `production`. |
| `LANDING_PROCESSOR_CONFIG_DIR` | Dockerfile: `/app-config`; `loadConfig`, `doctor`. |
| `LANDING_PROCESSOR_WORK_DIR` | Dockerfile: `/app`; разрешение путей в `cli.js`. |
| `LANDING_PROCESSOR_INPUT_DIR` | Dockerfile: `/app/input`; `cli.js`. |
| `LANDING_PROCESSOR_OUTPUT_DIR` | Dockerfile: `/app/output`; `cli.js`. |
| `LANDING_PROCESSOR_INJECT` | `cli.js`: `1` / `true` → как `--inject-our-scripts`. |
| `LANDING_PROCESSOR_MINIFY_JS` | `cli.js`: `1` / `true` → как `--minify-js`. |
| `LANDING_PROCESSOR_LIGHTHOUSE_THROTTLING` | `07-lighthouse.js`: в т.ч. значение **`mobile`**. |
| `LANDING_PROCESSOR_LIGHTHOUSE_GZIP` | `07-lighthouse.js`: `1` / `true` → gzip статики для Lighthouse. |
| `PUPPETEER_SKIP_DOWNLOAD` | Dockerfile deps: не тянуть Chromium npm-пакетом. |
| `PUPPETEER_EXECUTABLE_PATH` | Dockerfile: `/usr/bin/chromium`; fallback в `07-lighthouse.js`. |
| `CHROME_PATH` | Dockerfile: `/usr/bin/chromium`; fallback в `07-lighthouse.js`. |
| `npm_package_version` | `08-finalize.js`: строка версии в отчёте, если нет `config.version`. |

### Логи и цвет

| Переменная | Где |
|------------|-----|
| `LOG_LEVEL` | `src/utils/logger.js` (например `info`; в `templates/docker-compose.user.yml` пример). |
| `NO_COLOR` | `1` / `true` — без ANSI (`logger.js`); дублирует смысл `--no-color`. |

### Отдельный контейнер Lighthouse

| Переменная | Назначение |
|------------|------------|
| `PROJECT_NAME` | Имя подкаталога в `./output` для аудита (`docker-compose.yml`, entrypoint). |
| `LIGHTHOUSE_OUTPUT_ROOT` | Корень с проектами (по умолчанию `/lighthouse-output`). |
| `LIGHTHOUSE_SERVE_PORT` | Порт `serve` (по умолчанию **8765**). |
| `CHROME_PATH` | В `Dockerfile.lighthouse`: `/usr/bin/chromium`. |
| `PUPPETEER_SKIP_CHROMIUM_DOWNLOAD` | В `Dockerfile.lighthouse`. |

### AIO-Checker (`docker compose … aio-check`)

| Переменная | Назначение |
|------------|------------|
| `PROJECT_NAME` | Подкаталог в `./output` (см. entrypoint; те же правила, что у Lighthouse). |
| `LIGHTHOUSE_OUTPUT_ROOT` | Корень проектов внутри контейнера (по умолчанию `/lighthouse-output` = хост `./output`). |
| `SPYOWL_CONFIG_ROOT` | Где искать `checker.config.json` в первую очередь (по умолчанию `/spyowl-config` = хост `./config`). |
| `CHECK_REQUIRE_CHECKER_CONFIG` | `1` — обязателен `checker.config.json` в `SPYOWL_CONFIG_ROOT` или в `LIGHTHOUSE_OUTPUT_ROOT`. |

### Viewer (`docker compose … viewer`)

| Переменная | Назначение |
|------------|------------|
| `PROJECT_NAME` | Как у Lighthouse / aio-check. |
| `LIGHTHOUSE_OUTPUT_ROOT` | Корень `./output` внутри контейнера. |
| `VIEWER_PORT` | Проброс на **`PORT`** в контейнере (по умолчанию **3001**; см. `ports:` в compose). |
| `HOST` | В compose: `0.0.0.0`. |
| `SPYOWL_VIEWER_CONFIG_ROOT` | Каталог viewer-конфига (по умолчанию `/spyowl-viewer-config` = хост `./config-viewer`). |
| `CHOKIDAR_USE_POLLING` | В compose по умолчанию `1` — polling для file watcher на томах. |
| `COMPILATOR_ROOT` | **Только сервис `viewer-dev` (профиль `viewer-dev`):** хост-путь к репозиторию Compilator → монт **`/compilator:rw`** (перекрывает дерево из образа). В compose для валидности подстановки задан fallback **`D:/WORK_EPC/TeamLeader/Compilator`** — переопределите **`COMPILATOR_ROOT`** в **`.env`**, если путь другой. |

## Отчёт и CI

- После прогона откройте **`output/README.md`**: сводка, таблицы, Lighthouse (если был), ошибки шагов.
- В конце файла — закомментированный блок **`<!-- spyowl-report:v1:... -->`** для машинного разбора.
- **`npm run check-kpi`** / `node ./scripts/check-report-kpi.mjs [путь к README.md]` — код выхода **1**, если в payload `kpi.pass === false` (по умолчанию читает `./output/README.md` относительно CWD).
- В репозитории **нет** workflow GitHub Actions (каталог `.github/workflows` отсутствует); ориентир для своего CI — [Справочник команд → CI](#ci).

Подробный пример структуры отчёта см. в сгенерированном файле [output/README.md](output/README.md) после локального прогона.

## Скрипты в `scripts/`

Полное описание аргументов и примеров: [Справочник команд → Скрипты](#скрипты-каталога-scripts).

| Файл | Назначение |
|------|------------|
| `check-report-kpi.mjs` | Проверка KPI в trailer отчёта (см. выше). |
| `docker-semver-tags.mjs` | Печать команд `docker tag` / `docker push` для релиза; версия по умолчанию читается из **`./package.json` текущего каталога**; опции **`--version`**, **`--image`**. |

## Разработка и тестирование

```bash
npm ci
npm test
```

Тесты на **Vitest** (`vitest`, `@vitest/coverage-v8` в devDependencies). Файлы `*.test.js` лежат в `./src/steps/`, `./src/utils/` (в т.ч. `minify-error`, `sharp-decode`, …), `./src/config/`; отдельный набор тестов aio-checker — в `./tools/aio-checker/tests/` (запуск: `npm test` из `./tools/aio-checker`). Покрытие из корня без отдельного npm-скрипта: `npx vitest run --coverage`. Сводка: [Справочник команд → Тесты](#тесты-корень-репозитория).

## Известные ограничения и пробелы

- **Lighthouse** в пайплайне требует рабочий **Chromium** и зависимости `lighthouse` + `chrome-launcher` (в Docker уже есть).
- **Sharp / растры:** часть PNG с проблемными метаданными декодируется с мягким режимом (`failOn: 'none'` в утилите декода), чтобы по возможности всё равно получить WebP и деривативы — см. `src/utils/sharp-decode.js`.
- Флаг **`--aggressive-dead-js`** описан в `--help`, но **ни один шаг не читает** `ctx.flags.aggressiveDeadJs` в текущей кодовой базе; поведение «лишнего» JS задаётся через **`blacklist.deadJs`**.
- Отдельный сервис **`docker compose … lighthouse`** использует свой образ и **не** вызывает Node-пайплайн репозитория — только Lighthouse CLI над уже собранным `output/`.

---

*Документация сверена с выводом `node src/cli.js --help` (единая точка входа, подкоманд с отдельной справкой нет).*
