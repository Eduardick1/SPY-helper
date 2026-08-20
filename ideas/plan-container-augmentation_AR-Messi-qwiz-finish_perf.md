# План расширения контейнера landing-processor (AR-Messi-qwiz-finish / mobile perf)

**Документ подготовлен субагентом DevOps Automator** (не главным координатором). Цель — связать рекомендации трёх файлов `ideas/*_AR-Messi-qwiz-finish_mobile.md` с реальной архитектурой репозитория `SpyOwlUnified` и описать, как расширить Docker/CLI-пайплайн так, чтобы улучшения применялись при запуске `docker compose` или `node …/cli.js`.

---

## 1. Краткое резюме синтеза рекомендаций

### Общий диагноз (все три источника согласны)

- **Performance ~76**, **FCP / SI ~2.1 с**, **LCP ~6.1 с**, **TTI ~6.2 с**, **TBT низкий**, **CLS почти нулевой**.
- Узкое место — **не main thread**, а **поздний LCP** и близость **TTI к LCP**: критичны **приоритет и размер LCP-ресурса**, **цепочка до первого экрана**, **блокирующие CSS/JS**, при необходимости — **сеть/CDN** на проде.

### Что относится к контейнеру и офлайн-пайплайну (build-time / статический артефакт)

Под контролем процессора лендинга (репо):

- Форматы и вес изображений/видео, **width/height**, **`fetchpriority` / `loading`**, эвристики «первые N картинок eager».
- **Минификация HTML/CSS** (и опционально JS), **консолидация CSS + PurgeCSS** (меньше блокирующего CSS).
- **Инъекция фрагментов** (`our-scripts.html`) — уже есть задел под **`preconnect`** к трекинг-домену при включённом инжекте.
- Локальный прогон **Lighthouse** и артефакты в **`output/<project>/speed_test/`**.

### Что в основном CDN / origin / прод-инфра (не решается только контейнером)

- **HTTP/2, HTTP/3**, географически близкий **CDN**, **Brotli/gzip на edge**, **Cache-Control / immutable** для версионированной статики.
- **RUM**, регрессионный мониторинг в проде.

Эти пункты остаются рекомендациями для деплоя; контейнер может лишь **готовить более лёгкий статический бUNDLE** и **согласованные локальные замеры**.

---

## 2. Текущее состояние в этом репозитории

### 2.1. Образ (`Dockerfile`)

- **Многостадийная сборка**: стадия `deps` (`npm ci`/`npm install` с `PUPPETEER_SKIP_DOWNLOAD=true`) → стадия `runtime`.
- **Базовый образ**: `node:20-slim`.
- **APT в runtime**: `tini`, `ffmpeg`, `webp`, **Chromium** + типичный набор библиотек для headless, `fonts-liberation`.
- **Копируются**: `src/`, `templates/`, `scripts/`, `node_modules` из deps, `package.json`.
- **Каталоги**: создаются `/app-config`, `/app/input`, `/app/output`.
- **Переменные окружения по умолчанию**:
  - `NODE_ENV=production`
  - `LANDING_PROCESSOR_CONFIG_DIR=/app-config`
  - `LANDING_PROCESSOR_WORK_DIR=/app`
  - `LANDING_PROCESSOR_INPUT_DIR=/app/input`
  - `LANDING_PROCESSOR_OUTPUT_DIR=/app/output`
  - `PUPPETEER_SKIP_DOWNLOAD=true`
  - `PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium`
  - `CHROME_PATH=/usr/bin/chromium`
- **Точка входа**: `ENTRYPOINT ["/usr/bin/tini", "--", "node", "/app/src/cli.js"]`
- **CMD по умолчанию**: `["--input", "/app/input", "--output", "/app/output"]`

### 2.2. Compose (`docker-compose.yml`)

- Сервис **`processor`**, образ `spyowl-unified:local`, сборка из корня.
- **Тома**: `./input:/app/input:ro`, `./output:/app/output:rw`.
- Комментарий допускает override флагов (пример: `--skip-lighthouse`).
- **Том для `/app-config` по умолчанию не смонтирован** — переопределения из каталога конфигурации в контейнере потребуют явного volume или копирования файлов в образ/контейнер.

### 2.3. CLI и разрешение путей (`src/cli.js`)

- Документированный порядок: **`--input` / `--output`** → **`LANDING_PROCESSOR_INPUT_DIR` / `_OUTPUT_DIR`** → `<workDir>/input|output` (`LANDING_PROCESSOR_WORK_DIR` или cwd).
- Дополнительно: **`LANDING_PROCESSOR_INJECT`** (`1`/`true`) включает инжект наших скриптов вместе с флагом `--inject-our-scripts`.
- Важно для планирования: флаг **`--config <path>`** объявлен в CLI и попадает в `flags`, но **`src/config/loader.js` не использует `flags.config`** — полный JSON-override из одного файла **уточнить в коде `loader.js` / связать с `loadConfig`** при внедрении.

### 2.4. Пайплайн обработки (`src/commands/process-spyowl.js`)

Последовательность шагов (имена классов → файлы):

| Порядок | Шаг | Файл | Кратко |
|--------|-----|------|--------|
| — | unpack | `src/steps/01-unpack.js` | распаковка входа |
| — | backup-original | `src/steps/015-backup-original.js` | бэкап |
| — | rename-to-index | `src/steps/017-rename-to-index.js` | переименование |
| — | clean | `src/steps/02-clean.js` | очистка по blacklist |
| — | fetch-external | `src/steps/025-fetch-external.js` | вытягивание внешних ресурсов (`--skip-fetch-external`) |
| — | internalize-links | `src/steps/027-internalize-links.js` | внутренние ссылки |
| — | strip-phone-lib | `src/steps/028-strip-phone-lib.js` | вырезание phone lib |
| — | inject | `src/steps/03-inject.js` | инжект `our-scripts` (опционально) |
| — | normalize | `src/steps/035-normalize.js` | нормализация |
| — | macros | `src/steps/04-macros.js` | макросы |
| — | extract-inline | `src/steps/045-extract-inline.js` | inline |
| — | fix-broken-refs | `src/steps/047-fix-broken-refs.js` | починка ссылок/srcset |
| — | **html-image-attrs** | `src/steps/049-html-image-attrs.js` | eager/lazy, `fetchpriority`, размеры через sharp |
| — | **media** | `src/steps/05-media.js` | raster → **WebP**, видео → **WebM**, squeeze ≤100 KB |
| — | css-clean-fonts | `src/steps/053-css-clean-fonts.js` | шрифты |
| — | extract-data-urls | `src/steps/054-extract-data-urls.js` | data URLs |
| — | **css-consolidate** | `src/steps/055-css-consolidate.js` | PurgeCSS + консолидация в `css/style.min.css` (`--skip-css-purge`, `--css-safelist`) |
| — | **minify** | `src/steps/06-minify.js` | HTML/CSS всегда; JS только `--minify-js` |
| — | prune | `src/steps/065-prune.js` | удаление неиспользуемых файлов |
| — | **lighthouse** | `src/steps/07-lighthouse.js` | локальный **HTTP static server**, mobile + desktop |
| — | finalize | `src/steps/08-finalize.js` | финализация |

### 2.5. Конфиг по умолчанию (`src/config/loader.js`, `src/config/defaults/`)

- Слои: встроенные defaults → файлы в **`LANDING_PROCESSOR_CONFIG_DIR`** (по умолчанию `/app-config`) → CLI-пути к отдельным файлам (`--blacklist`, `--our-scripts`, …).
- **`html-image-attrs`**: дефолты в `src/config/defaults/html-image-attrs.json` (`eagerImageCount`, `eagerImageIds`, `fetchPriorityHighForEager`, `addDecodingAsync`).
- **`media`**: в defaults минимум `{ "minBytesForWebp": 0 }` — поведение основной конвертации в **`src/steps/05-media.js`**.

### 2.6. Медиа и форматы (`src/steps/05-media.js`)

- Конвертация растров: в основном **→ `.webp`** (`sharp`, quality 80), не отдельная ветка «AVIF как основной выход для всех исходников» (AVIF участвует в **squeeze** для уже существующих `.avif`/при перекодировании в squeeze-цикле — **уточнить при расширении**, если нужен системный AVIF-first).
- Видео: **ffmpeg** → VP9/Opus **`.webm`**.
- Ограничение размера изображений: цикл уменьшения до **≤100 KB** где возможно.

### 2.7. Lighthouse (`src/steps/07-lighthouse.js`)

- Поднимается **`http.createServer`** без **gzip/Brotli** — ответы отдаются как есть (важно для сравнения с продом: локально сеть «быстрая», метрики завязаны на Lighthouse **emulation/throttling по умолчанию**).
- **Mobile**: `screenEmulation` **360×640**, `deviceScaleFactor: 2`.
- Запуск **desktop** и **mobile** подряд; отчёты: `output/<project>/speed_test/<project>_<ts>_<mobile|desktop>.{html,md}`.
- Chromium: `PUPPETEER_EXECUTABLE_PATH` / `CHROME_PATH`, retry с `--no-sandbox` при ошибках песочницы.

### 2.8. Инжект и resource hints (`templates/our-scripts.html`, `src/config/defaults/our-scripts.html`)

- При включённом инжекте есть **`rel="preconnect"`** к `{TRACKING_DOMAIN}` — частичное покрытие рекомендаций про **preconnect** (остальные origin — **уточнить шаблон/макросы** под конкретный лендинг).

---

## 3. Предлагаемые дополнения по слоям

### 3.1. Образ (Dockerfile)

- **Пакеты**: при появлении этапа «опционально генерировать AVIF» или CLI-утилит — добавить зависимости осознанно (сейчас **sharp** закрывает большую часть; системный `webp` уже есть). Любые новые бинарники — с обоснованием размера образа.
- **ENV defaults** (идеи для внедрения в коде, не выдуманные имена): например **`LANDING_PROCESSOR_*`** для включения новых пост-обработок (preload, порог AVIF, профиль Lighthouse), чтобы `docker run -e …` не требовал длинных CLI без необходимости.
- **Конфиг-каталог**: при использовании кастомных JSON в рантайме убедиться, что в compose или в инструкции явно монтируется **`/app-config`** → локальная папка с `html-image-attrs.json`, `macros.conf` и т.д.

### 3.2. Compose (`docker-compose.yml`)

- Добавить **опциональный** volume `- ./app-config:/app-config:ro` (или другое имя на хосте) — чтобы переопределения из п. 2.5 применялись без пересборки образа.
- **Лимиты ресурсов** (`deploy.resources` / `mem_limit`): иметь смысл для CI или слабых машин при Lighthouse+Chromium; на чистой разработке — опционально.
- **Sidecars** (отдельный nginx с gzip/brotli): имеет смысл только если цель — **приблизить Lighthouse к продовой доставке**; иначе усложнение без изменения статических файлов. Допустимо как **опциональный профиль** `docker-compose.lighthouse-prodlike.yml` — **уточнить по продуктовым целям**.

### 3.3. CLI / конфиг / новые шаги (новые флаги или `LANDING_PROCESSOR_*`)

Группы улучшений из трёх idea-файлов и привязка к коду:

| Рекомендация | Где реализовать в репо | Идеи параметров |
|--------------|------------------------|-----------------|
| Один точечный **preload** LCP-изображения | новый шаг после определения «героя» или расширение `html-image-attrs` / отдельный JSON с URL | `LANDING_PROCESSOR_LCP_PRELOAD=1`, конфиг `lcp-preload.json`, или флаг `--lcp-preload-href` |
| **preconnect** к CDN/API | расширить шаблон `our-scripts.html` или отдельный фрагмент + список origin из конфига | файлы в `/app-config` или `macros` |
| **AVIF/WebP + srcset/sizes** | сейчас упор на WebP; responsive наборы — **уточнить в шагах после media** (`049`, `047`, генерация `<picture>`) | флаги формата приоритета, генерация нескольких ширин |
| **Critical CSS** | новый шаг или интеграция с `055-css-consolidate.js` | включение извлечения critical / отложенная загрузка остального CSS — **уточнить в новом модуле** |
| **Сжатие статики** | на этапе отдачи в Lighthouse или отдельная команда «паковать .br/.gz копии» | не влияет на файлы на диске без явного шага |
| **Согласованность Lighthouse с mobile** | `src/steps/07-lighthouse.js`: сейчас заданы `formFactor` и `screenEmulation`; **throttling** не переопределён явно в коде — используются настройки Lighthouse по умолчанию | опции **`throttling`, `screenEmulationPreset`** через env, например `LANDING_PROCESSOR_LIGHTHOUSE_THROTTLING=preset` или JSON |

Уже существующие рычаги (не забывать при прогоне):

- `--skip-media`, `--skip-lighthouse`, `--skip-css-purge`, `--css-safelist`, `--minify-js`, `--inject-our-scripts`, `LANDING_PROCESSOR_INJECT`.

---

## 4. Порядок внедрения (фазы)

### Фаза A — быстрые wins (без ломки архитектуры)

- Монтирование **`/app-config`** в compose и документирование override для `html-image-attrs.json` (например `eagerImageIds`, `eagerImageCount` под реальный LCP).
- Проверка инжекта **`preconnect`** через `--inject-our-scripts` / `LANDING_PROCESSOR_INJECT` и макроса `TRACKING_DOMAIN`.
- Включить **`--minify-js`** там, где безопасно для лендинга.

### Фаза B — средние (кодовые изменения в шагах)

- Явный **preload** для выбранного LCP-ресурса (конфиг/эвристика).
- Расширение медиа-пайплайна: **AVIF-first** или **несколько ширин WebP/AVIF** + правки **srcset** — **реализовать в новых/существующих шагах** (`05-media.js`, `049-html-image-attrs.js`, `047-fix-broken-refs.js`).
- **Critical CSS** / async для некритичного CSS — отдельный шаг после стабилизации `055-css-consolidate.js`.

### Фаза C — мониторинг и воспроизводимость

- Зафиксировать в коде/доке параметры Lighthouse (throttling, CPU slowdown), чтобы сравнения **`speed_test`** между прогонами были сопоставимы.
- Опционально: второй профиль compose с **прокси**, имитирующим сжатие на CDN.

---

## 5. Риски и проверка

| Риск | Митигация |
|------|-----------|
| PurgeCSS удаляет нужные классы | `--skip-css-purge` или `--css-safelist`; проверка визуально + Lighthouse |
| Минификация ломает HTML | уже видны случаи ошибок minify в отчётах — точечно отключать проблемные участки или чинить HTML до minify |
| Локальный Lighthouse ≠ прод | сравнивать тренды по одному и тому же шагу; для CDN-метрик — прод/RUM |
| Раздувание образа | каждый новый APT-пакет — обоснование |

**Валидация по артефактам процессора:**

- Смотреть **`output/<project>/speed_test/*_mobile.md`** и **`.html`** (как в отчёте `AR-Messi-qwiz-finish_20260430-225351_mobile`).
- Сравнивать **LCP, FCP, TTI** до/после изменений при неизменных флагах Lighthouse.
- Контролировать **`READY.md` / `READY.json`** на предупреждения по шагам `media`, `minify`, `lighthouse`, `html-image-attrs`.

---

*Конец плана.*
