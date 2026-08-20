import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { WebSocketServer } from "ws";
import chokidar from "chokidar";
import { lookup } from "mime-types";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_CONFIG_ROOT = path.resolve(path.join(__dirname, "config"));
const INPUT_DIR = process.env.INPUT_DIR
  ? path.resolve(process.env.INPUT_DIR)
  : path.join(__dirname, "input");
const PORT = Number(process.env.PORT) || 3001;
const HOST = process.env.HOST || "0.0.0.0";
const LIVERELOAD_PATH = "/__livereload";

const MAX_TEXT_FILE_BYTES =
  Number(process.env.MAX_TEXT_FILE_BYTES) > 0
    ? Number(process.env.MAX_TEXT_FILE_BYTES)
    : 15 * 1024 * 1024;

const TRUST_ENV = String(process.env.TRUST_PROXY || "").toLowerCase();
const CHOKIDAR_USE_POLLING =
  String(process.env.CHOKIDAR_USE_POLLING || "").toLowerCase() === "1" ||
  String(process.env.CHOKIDAR_USE_POLLING || "").toLowerCase() === "true";

const TEXT_EXT = new Set([
  ".html",
  ".htm",
  ".css",
  ".js",
  ".mjs",
  ".cjs",
  ".json",
  ".svg",
  ".map",
  ".txt",
  ".xml",
  ".md",
  ".webmanifest",
]);
const TEXT_APPLICATION = new Set([
  "application/javascript",
  "application/json",
  "application/manifest+json",
  "application/xml",
  "text/javascript",
  "text/xml",
  "text/plain",
  "text/css",
]);

const LR_INLINE = `<script>(function(){var p=location.protocol==="https:"?"wss:":"ws:";var u=p+"//"+location.host+"${LIVERELOAD_PATH}";function c(){var w=new WebSocket(u);w.onmessage=function(){location.reload()};w.onclose=function(){setTimeout(c,1e3)}}c()})()<\/script>`;

function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

function parsePublicBaseUrl(raw) {
  if (!raw || !String(raw).trim()) return null;
  try {
    const u = new URL(String(raw).trim());
    if (u.search || u.hash) return null;
    return `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}

function shouldTransformCdn(ext, mime) {
  if (TEXT_EXT.has(ext)) return true;
  const m = mime ? String(mime).split(";")[0].trim().toLowerCase() : "";
  if (m.startsWith("text/")) return true;
  if (TEXT_APPLICATION.has(m)) return true;
  if (m.includes("+json") || m.includes("+xml")) return true;
  return false;
}

function isPathInside(landingRoot, filePath) {
  const L = path.resolve(landingRoot);
  const F = path.resolve(filePath);
  if (F === L) return true;
  return F.startsWith(L + path.sep);
}

/** Реальный путь; symlink вне лендинга — false. */
async function isPathAllowed(landingRoot, filePath) {
  let landingResolved;
  try {
    landingResolved = await fsp.realpath(landingRoot);
  } catch {
    landingResolved = path.resolve(landingRoot);
  }
  let rp;
  try {
    rp = await fsp.realpath(filePath);
  } catch {
    return isPathInside(landingRoot, filePath);
  }
  return isPathInside(landingResolved, rp);
}

/** Dirent: каталог или symlink → каталог (lstat даёт isDirectory=false для ссылки). */
function isLandingChildDirectory(inputDir, e) {
  if (e.isDirectory()) return true;
  if (!e.isSymbolicLink()) return false;
  try {
    const p = path.join(inputDir, e.name);
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function tryResolveLanding(inputDir) {
  const d = path.resolve(inputDir);
  if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) {
    return { error: `Каталог input/ не найден или не директория: ${d}` };
  }
  const entries = fs.readdirSync(d, { withFileTypes: true });
  const dirs = entries.filter((e) => isLandingChildDirectory(d, e));
  if (dirs.length === 0) {
    return { error: "В input/ нет папок. Ожидается ровно одна папка с лендингом." };
  }
  if (dirs.length > 1) {
    const names = dirs.map((x) => x.name).join(", ");
    return { error: `В input/ найдено ${String(dirs.length)} папок: ${names}. Должна быть ровно одна.` };
  }
  const name = dirs[0].name;
  const root = path.join(d, name);
  const indexPath = path.join(root, "index.html");
  if (!fs.existsSync(indexPath) || !fs.statSync(indexPath).isFile()) {
    return { error: `В папке лендинга "${name}" нет index.html в корне.` };
  }
  return { root, name };
}

const MACRO_FORM = "{{form}}";
const MACRO_BRAND_NAME =
  "{{aio.visit.fields.offer_name.for_visitors}}";

/** Только корень проекта: `<repo>/config/` рядом с server.mjs. */
async function readServerConfigText(fileName) {
  const candidate = path.join(SERVER_CONFIG_ROOT, fileName);
  let rp;
  try {
    rp = await fsp.realpath(candidate);
  } catch {
    return "";
  }
  if (!isPathInside(SERVER_CONFIG_ROOT, rp)) {
    return "";
  }
  try {
    return await fsp.readFile(candidate, "utf8");
  } catch {
    return "";
  }
}

async function readConfigFormHtml() {
  return readServerConfigText("form.html");
}

async function readConfigBrandName() {
  const raw = await readServerConfigText("config.json");
  try {
    const o = JSON.parse(raw);
    if (o && typeof o.brand_name === "string") {
      return o.brand_name;
    }
  } catch {
    /* invalid JSON */
  }
  return "";
}

async function applyLandingMacros(text) {
  const [formHtml, brandName] = await Promise.all([
    readConfigFormHtml(),
    readConfigBrandName(),
  ]);
  let out = text.split(MACRO_FORM).join(formHtml);
  out = out.split(MACRO_BRAND_NAME).join(brandName);
  return out;
}

function applyCdn(text, cdn) {
  return text.split("{{cdn}}").join(cdn);
}

function injectCdnGlobal(html, cdn) {
  const tag = `  <script>window.__CDN_BASE__=${JSON.stringify(cdn)};<\/script>\n`;
  if (/<\s*head[^>]*>/i.test(html)) {
    return html.replace(/<\s*head([^>]*)>/i, (m) => `${m}\n${tag}`);
  }
  return tag + html;
}

function injectLivereload(htmlAfterCdn, cdn) {
  const withCdn = injectCdnGlobal(htmlAfterCdn, cdn);
  if (/<\/body>/i.test(withCdn)) {
    return withCdn.replace(/<\/body>/i, `${LR_INLINE}\n</body>`);
  }
  return withCdn + LR_INLINE;
}

const CHOKIDAR_IGNORED = [
  /(^|[\\/])\.git([\\/]|$)/,
  /(^|[\\/])node_modules([\\/]|$)/,
  /\.(swp|tmp|bak)$/i,
  /~$/,
  /(^|[\\/])\.#/,
  /(^|[\\/])Thumbs\.db$/i,
];

function resolveWatchRoot(landRoot) {
  try {
    return fs.realpathSync(landRoot);
  } catch {
    return path.resolve(landRoot);
  }
}

function createWatcher(landRoot, onChange) {
  const watchRoot = resolveWatchRoot(landRoot);
  return chokidar.watch(watchRoot, {
    ignoreInitial: true,
    depth: 20,
    followSymlinks: true,
    usePolling: CHOKIDAR_USE_POLLING,
    awaitWriteFinish: { stabilityThreshold: 100, pollInterval: 100 },
    ignored: (p) => CHOKIDAR_IGNORED.some((re) => re.test(p)),
  }).on("all", onChange);
}

function safeDecodePathname(raw) {
  try {
    if (raw.includes("%")) {
      return decodeURIComponent(raw);
    }
    return raw;
  } catch {
    return null;
  }
}

function applyTrustProxy(app) {
  if (TRUST_ENV === "all") {
    app.set("trust proxy", true);
  } else if (/^\d+$/.test(String(process.env.TRUST_PROXY || ""))) {
    app.set("trust proxy", Number(process.env.TRUST_PROXY));
  } else if (["1", "true", "yes"].includes(TRUST_ENV)) {
    app.set("trust proxy", 1);
  }
}

function cdnForRequest(req) {
  const fromEnv = parsePublicBaseUrl(process.env.PUBLIC_BASE_URL);
  if (fromEnv) return fromEnv;
  if (String(process.env.PUBLIC_BASE_URL || "").trim() && !fromEnv) {
    return `${req.protocol}://${(req.get("host") || `localhost:${String(PORT)}`).split(",")[0].trim()}`;
  }
  if (req.app.get("trust proxy")) {
    const host = (req.get("X-Forwarded-Host") || req.get("host") || "localhost")
      .toString()
      .split(",")[0]
      .trim();
    const proto = (req.get("X-Forwarded-Proto") || req.protocol)
      .toString()
      .split(",")[0]
      .trim();
    if (host) return `${proto}://${host}`;
  }
  const host = (req.get("host") || `localhost:${String(PORT)}`)
    .toString()
    .split(",")[0]
    .trim();
  return `${req.protocol}://${host}`;
}

export function buildStack(landRoot) {
  const wss = new WebSocketServer({ noServer: true });
  wss.on("connection", (ws) => {
    ws.on("error", () => {});
  });

  const app = express();
  app.set("x-powered-by", false);
  applyTrustProxy(app);

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    next();
  });

  app.get("/health", (req, res) => {
    res.status(200).type("text/plain").send("ok");
  });

  app.use(
    "/__compilator-config/aio-statick",
    express.static(path.join(SERVER_CONFIG_ROOT, "aio-statick"), {
      setHeaders(res, filePath) {
        if (filePath.endsWith(".css")) {
          res.setHeader("Content-Type", "text/css; charset=UTF-8");
        }
      },
    }),
  );

  app.get("*", async (req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return next();
    }
    const rawPath = req.path;
    if (rawPath === LIVERELOAD_PATH || rawPath.startsWith(LIVERELOAD_PATH + "/")) {
      return res
        .status(404)
        .set("Content-Type", "text/plain; charset=utf-8")
        .end();
    }
    if (
      rawPath === "/__compilator-config" ||
      rawPath.startsWith("/__compilator-config/")
    ) {
      return res
        .status(404)
        .set("Content-Type", "text/plain; charset=utf-8")
        .end();
    }
    let rel;
    if (rawPath === "/" || rawPath === "") {
      rel = "index.html";
    } else {
      const decoded = safeDecodePathname(rawPath);
      if (decoded == null) {
        return res.status(400).end();
      }
      const normalized = path.normalize(decoded).replace(/^[\\/]+/, "");
      if (normalized.includes("..") || path.isAbsolute(normalized)) {
        return res.status(400).end();
      }
      rel = normalized.replace(/\\/g, "/");
    }
    const filePath = path.join(landRoot, rel);
    if (!isPathInside(landRoot, filePath)) {
      return res.status(400).end();
    }
    let st;
    try {
      st = await fsp.stat(filePath);
    } catch {
      return res
        .status(404)
        .set("Content-Type", "text/plain; charset=utf-8")
        .end();
    }
    if (st.isDirectory() || !st.isFile()) {
      return res
        .status(404)
        .set("Content-Type", "text/plain; charset=utf-8")
        .end();
    }
    if (!(await isPathAllowed(landRoot, filePath))) {
      return res.status(403).end();
    }
    const cdn = cdnForRequest(req);
    const ext = path.extname(filePath).toLowerCase();
    const type = lookup(filePath) || "application/octet-stream";
    const isText = shouldTransformCdn(ext, type);

    if (isText) {
      if (st.size > MAX_TEXT_FILE_BYTES) {
        return res
          .status(413)
          .type("text/plain")
          .set("X-Max-Text-Bytes", String(MAX_TEXT_FILE_BYTES))
          .send("file too large for cdn transform");
      }
      let body = await fsp.readFile(filePath, "utf8");
      body = await applyLandingMacros(body);
      body = applyCdn(body, cdn);
      if (ext === ".html" || ext === ".htm") {
        body = injectLivereload(body, cdn);
      }
      const t = String(type).split(";")[0];
      if (
        !t.includes("charset") &&
        (ext === ".html" || ext === ".js" || ext === ".css" || t.includes("html") || t.includes("json"))
      ) {
        res.setHeader("Content-Type", `${t}; charset=utf-8`);
      } else {
        res.setHeader("Content-Type", type);
      }
      if (req.method === "HEAD") {
        return res.end();
      }
      return res.send(body);
    }
    res.setHeader("Content-Type", type);
    if (req.method === "HEAD") {
      return res.end();
    }
    return fs.createReadStream(filePath).on("error", next).pipe(res);
  });

  app.use((req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
      return res
        .status(404)
        .set("Content-Type", "text/plain; charset=utf-8")
        .end();
    }
    res
      .status(404)
      .set("Content-Type", "text/plain; charset=utf-8")
      .end();
  });

  app.use((err, _req, res, _next) => {
    if (err instanceof URIError) {
      return res.status(400).end();
    }
    if (!res.headersSent) {
      const n = Number(err.statusCode || err.status);
      const code =
        Number.isFinite(n) && n >= 400 && n < 600 ? Math.trunc(n) : 500;
      res.status(code).end();
    }
  });

  function broadcastReload() {
    const msg = "reload";
    for (const client of wss.clients) {
      if (client.readyState === 1) {
        try {
          client.send(msg);
        } catch {
          // ignore
        }
      }
    }
  }
  const notify = debounce(broadcastReload, 200);
  const watcher = createWatcher(landRoot, () => notify());

  const server = http.createServer(app);
  server.on("upgrade", (request, socket, head) => {
    const p = (request.url || "").split("?")[0] || "/";
    if (p === LIVERELOAD_PATH || p.startsWith(LIVERELOAD_PATH + "/")) {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit("connection", ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  return { app, server, wss, watcher, broadcastReload };
}

const thisFile = path.resolve(fileURLToPath(import.meta.url));
const isEntry =
  process.argv[1] && path.resolve(process.argv[1]) === thisFile;

function runMain() {
  const r = tryResolveLanding(INPUT_DIR);
  if (r.error) {
    console.error(`Ошибка: ${r.error}`);
    process.exit(1);
  }
  const landRoot = r.root;
  console.log(`Лендинг: ${r.name}`);
  console.log(`Корень: ${landRoot}`);

  const { server, watcher } = buildStack(landRoot);
  server.on("error", (err) => {
    if (err && err.code === "EADDRINUSE") {
      console.error(
        [
          `Ошибка: порт ${String(PORT)} уже занят (HOST=${String(HOST)}).`,
          "Как исправить:",
          `  • Другой порт: set PORT=3002 (cmd) или $env:PORT=3002; npm start (PowerShell)`,
          `  • Windows: netstat -ano | findstr :${String(PORT)} затем taskkill /PID <pid> /F`,
          "  • Linux/macOS: lsof -i tcp:" + String(PORT) + " или fuser -k " + String(PORT) + "/tcp",
        ].join("\n"),
      );
      process.exit(1);
    }
    console.error(err);
    process.exit(1);
  });
  watcher
    .on("ready", () => {
      console.log("Watcher: livereload (chokidar) активен.");
    })
    .on("error", (err) => {
      console.error("Watcher error:", err);
    });
  server.listen(PORT, HOST, () => {
    console.log(
      `HTTP: http://${HOST === "0.0.0.0" ? "127.0.0.1" : HOST}:${String(PORT)}`,
    );
    console.log(`Livereload WS: ${LIVERELOAD_PATH}`);
  });
}

if (isEntry) {
  runMain();
}
