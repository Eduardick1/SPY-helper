import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fsp from "node:fs/promises";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test, describe, before, after } from "node:test";
import { WebSocket } from "ws";
import { buildStack, tryResolveLanding } from "../server.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const fixOk = path.join(__dirname, "fixtures", "ok-input");

function httpGet(port, p, headers = {}) {
  return new Promise((resolve, reject) => {
    http
      .get(
        {
          hostname: "127.0.0.1",
          port,
          path: p,
          headers: { host: `127.0.0.1:${String(port)}`, ...headers },
        },
        (res) => {
          const chunks = [];
          const contentType = res.headers["content-type"];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () =>
            resolve({
              status: res.statusCode,
              body: Buffer.concat(chunks),
              contentType,
            }),
          );
        },
      )
      .on("error", reject);
  });
}

const landRoot = (() => {
  const r = tryResolveLanding(fixOk);
  if (r.error) {
    throw new Error(r.error);
  }
  return r.root;
})();

describe("tryResolveLanding", () => {
  test("ok fixture", () => {
    const r = tryResolveLanding(fixOk);
    assert.ok("root" in r && r.root);
    assert.equal(r.name, "sample");
  });

  test("zero subfolders", () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "ci-0-"));
    const r = tryResolveLanding(d);
    assert.equal(r.error.includes("нет папок"), true);
  });

  test("two subfolders", () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "ci-2-"));
    fs.mkdirSync(path.join(d, "a"));
    fs.mkdirSync(path.join(d, "b"));
    const r = tryResolveLanding(d);
    assert.equal(r.error.includes("2"), true);
  });

  test("single symlink child to directory with index.html (viewer wrap)", (t) => {
    const wrap = fs.mkdtempSync(path.join(os.tmpdir(), "ci-symlink-"));
    const target = path.join(wrap, "real-site");
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, "index.html"), "<!doctype html><html></html>");
    const linkName = "_spyowl_landing";
    const linkPath = path.join(wrap, linkName);
    try {
      fs.symlinkSync(target, linkPath, "dir");
    } catch (e) {
      if (e && (e.code === "EPERM" || e.code === "EACCES")) {
        t.skip("symlink creation not permitted in this environment");
        return;
      }
      throw e;
    }
    const r = tryResolveLanding(wrap);
    assert.ok(!("error" in r && r.error), String(r.error || ""));
    assert.equal(r.name, linkName);
    assert.equal(path.resolve(r.root), path.resolve(linkPath));
  });

});

describe("http + cdn (buildStack)", () => {
  let srv;
  let wss;
  let watcher;
  let port;

  before(() => {
    const stack = buildStack(landRoot);
    srv = stack.server;
    wss = stack.wss;
    watcher = stack.watcher;
    return new Promise((res) => {
      srv.listen(0, "127.0.0.1", () => {
        port = srv.address().port;
        res();
      });
    });
  });

  after(async () => {
    if (watcher) {
      await watcher.close();
    }
    if (wss) {
      await new Promise((r) => wss.close(() => r()));
    }
    if (srv) {
      await new Promise((r) => srv.close(() => r()));
    }
  });

  test("GET /health", async () => {
    const { status, body } = await httpGet(port, "/health");
    assert.equal(status, 200);
    assert.equal(body.toString("utf8"), "ok");
  });

  test("GET /__compilator-config/aio-statick/sdk/main.css", async () => {
    const { status, body, contentType } = await httpGet(
      port,
      "/__compilator-config/aio-statick/sdk/main.css",
    );
    assert.equal(status, 200);
    assert.match(String(contentType || ""), /^text\/css/);
    const t = body.toString("utf8");
    assert.ok(t.length > 0);
    assert.match(t, /\{|\}/);
  });

  test("traversal / outside path — not 200", async () => {
    const { status } = await httpGet(port, "/%2e%2e%2f%2e%2e%2fserver.mjs");
    assert.notEqual(status, 200);
    assert.ok([400, 403, 404].includes(status));
  });

  test("invalid percent in path → 400 (error handler)", async () => {
    const { status } = await httpGet(port, "/x%2");
    assert.equal(status, 400);
  });

  test("404 unknown", async () => {
    const { status, contentType } = await httpGet(port, "/missing-file-99.bin");
    assert.equal(status, 404);
    assert.equal(contentType, "text/plain; charset=utf-8");
  });

  test("css: {{cdn}} replaced", async () => {
    const { status, body, contentType } = await httpGet(port, "/a.css");
    assert.equal(status, 200);
    assert.match(
      String(contentType || ""),
      /^text\/css/,
    );
    const t = body.toString("utf8");
    assert.match(t, /http:\/\/127\.0\.0\.1/);
    assert.equal(t.includes("{{cdn}}"), false);
  });

  test("js: {{cdn}} replaced in string literals (TZ example)", async () => {
    const { status, body } = await httpGet(port, "/script1.js");
    assert.equal(status, 200);
    const t = body.toString("utf8");
    assert.equal(t.includes("{{cdn}}"), false);
    assert.ok(
      t.includes(`http://127.0.0.1:${String(port)}/images/no-user-img.webp`),
    );
  });

  test("binary: identical to file on disk", async () => {
    const { status, body } = await httpGet(port, "/small.bin");
    assert.equal(status, 200);
    const disk = await fsp.readFile(path.join(landRoot, "small.bin"));
    assert.equal(Buffer.compare(body, disk), 0);
  });

  test("html: __CDN_BASE__ and livereload", async () => {
    const { status, body } = await httpGet(port, "/");
    assert.equal(status, 200);
    const t = body.toString("utf8");
    assert.equal(t.includes("__CDN_BASE__"), true);
    assert.equal(t.includes("/__livereload"), true);
  });

  test("html: {{form}} and brand macro from repo config/", async () => {
    const expectedForm = await fsp.readFile(
      path.join(root, "config", "form.html"),
      "utf8",
    );
    const cfg = JSON.parse(
      await fsp.readFile(path.join(root, "config", "config.json"), "utf8"),
    );
    assert.equal(typeof cfg.brand_name, "string");

    const { status, body } = await httpGet(port, "/");
    assert.equal(status, 200);
    const t = body.toString("utf8");
    assert.equal(t.includes("{{form}}"), false);
    assert.equal(
      t.includes("{{aio.visit.fields.offer_name.for_visitors}}"),
      false,
    );
    assert.ok(t.includes(cfg.brand_name));
    assert.ok(t.includes(expectedForm));
    assert.equal(t.includes("{{cdn}}"), false);
  });
});

test("WebSocket /__livereload connects", async () => {
  const r = tryResolveLanding(fixOk);
  const { server, wss, watcher } = buildStack(r.root);
  try {
    await new Promise((res) => {
      server.listen(0, "127.0.0.1", res);
    });
    const p = server.address().port;
    const wsUrl = `ws://127.0.0.1:${String(p)}/__livereload`;
    await new Promise((res, rej) => {
      const w = new WebSocket(wsUrl);
      w.on("open", () => {
        w.close();
        res();
      });
      w.on("error", rej);
    });
  } finally {
    if (watcher) await watcher.close();
    if (wss) await new Promise((r) => wss.close(() => r()));
    await new Promise((r) => server.close(() => r()));
  }
});

test("WebSocket on / is not upgraded (only /__livereload)", async () => {
  const r = tryResolveLanding(fixOk);
  const { server, wss, watcher } = buildStack(r.root);
  try {
    await new Promise((res) => server.listen(0, "127.0.0.1", res));
    const p = server.address().port;
    const wsUrl = `ws://127.0.0.1:${String(p)}/`;
    await new Promise((resolve, reject) => {
      const w = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        if (w.readyState === WebSocket.OPEN) {
          reject(new Error("WebSocket to / should not complete"));
        } else {
          try {
            w.terminate();
          } catch {
            /* */
          }
          resolve();
        }
      }, 1500);
      w.on("open", () => {
        clearTimeout(timer);
        try {
          w.close();
        } catch {
          /* */
        }
        reject(new Error("WebSocket to / should not open"));
      });
      w.on("error", () => {
        clearTimeout(timer);
        try {
          w.terminate();
        } catch {
          /* */
        }
        resolve();
      });
    });
  } finally {
    if (watcher) await watcher.close();
    if (wss) await new Promise((r) => wss.close(() => r()));
    await new Promise((r) => server.close(() => r()));
  }
});

test("subprocess exit 1: two input folders", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ci-fail-"));
  fs.mkdirSync(path.join(d, "a"));
  fs.mkdirSync(path.join(d, "b"));
  const out = spawnSync(process.execPath, [path.join(root, "server.mjs")], {
    cwd: root,
    env: { ...process.env, INPUT_DIR: d, PORT: "17999" },
    encoding: "utf8",
  });
  assert.equal(out.status, 1, out.stdout + out.stderr);
  assert.match(out.stderr, /Ошибка:/);
  assert.match(out.stderr, /2 папок/);
});

test("subprocess exit 1: zero input folders", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ci-fail0-"));
  const out = spawnSync(process.execPath, [path.join(root, "server.mjs")], {
    cwd: root,
    env: { ...process.env, INPUT_DIR: d, PORT: "17998" },
    encoding: "utf8",
  });
  assert.equal(out.status, 1, out.stdout + out.stderr);
  assert.match(out.stderr, /Ошибка:/);
  assert.match(out.stderr, /нет папок/);
});
