const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const os = require("os");
const checkRelativePathCacheBuster = require("../modules/checkRelativePathCacheBuster");
const { hasVersionCacheBusterQuery, isRelativeLocalUnderLanding } = checkRelativePathCacheBuster;

describe("hasVersionCacheBusterQuery", () => {
  it("определяет ?v и &v как параметр версии", () => {
    assert.equal(hasVersionCacheBusterQuery("./a.css?v=3"), true);
    assert.equal(hasVersionCacheBusterQuery("./a.css?x=1&v=2"), true);
    assert.equal(hasVersionCacheBusterQuery("./a.css?v"), true);
    assert.equal(hasVersionCacheBusterQuery("./a.css?foo=1&v"), true);
    assert.equal(hasVersionCacheBusterQuery("./a.css?foo=1&v&bar=2"), true);
  });

  it("не срабатывает на variant и произвольные значения", () => {
    assert.equal(hasVersionCacheBusterQuery("./a.css?variant=1"), false);
    assert.equal(hasVersionCacheBusterQuery("./a.css?foo=bar&victim=1"), false);
    assert.equal(hasVersionCacheBusterQuery("./a.css"), false);
    assert.equal(hasVersionCacheBusterQuery("./a.css?foo=v"), false);
  });
});

describe("checkRelativePathCacheBuster", () => {
  function fixture(indexHtml) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "chk-v-"));
    const inputDir = path.join(root, "input");
    const land = path.join(inputDir, "site");
    fs.mkdirSync(land, { recursive: true });
    fs.writeFileSync(path.join(land, "index.html"), indexHtml, "utf8");
    fs.writeFileSync(path.join(land, "style.css"), "body{}", "utf8");
    fs.writeFileSync(path.join(land, "pic.png"), ".", "utf8");
    return inputDir;
  }

  it("ошибка на относительном href с ?v", () => {
    const inputDir = fixture(
      '<!DOCTYPE html><html><head><link rel="stylesheet" href="style.css?v=1"/></head></html>'
    );
    const r = checkRelativePathCacheBuster(inputDir);
    assert.equal(r.status, "failed");
    assert.ok(r.errors.some((e) => e.includes("?v") && e.includes("style.css")));
  });

  it("пропускает внешний URL с ?v", () => {
    const inputDir = fixture(
      '<html><head><script src="https://ex.com/a.js?v=1"></script></head></html>'
    );
    const r = checkRelativePathCacheBuster(inputDir);
    assert.equal(r.status, "passed");
  });

  it("CSS url() относительный с cache-buster — ошибка", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "chk-vcss-"));
    const inputDir = path.join(root, "input");
    const land = path.join(inputDir, "site");
    fs.mkdirSync(land, { recursive: true });
    fs.writeFileSync(path.join(land, "index.html"), "<html></html>", "utf8");
    fs.writeFileSync(
      path.join(land, "a.css"),
      'body{background:url("pic.png?v=9")}',
      "utf8"
    );
    const r = checkRelativePathCacheBuster(inputDir);
    assert.equal(r.status, "failed");
    assert.ok(r.errors.some((e) => e.includes("pic.png")));
  });

  it("JS строка к ресурсу с ?v — ошибка", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "chk-vjs-"));
    const inputDir = path.join(root, "input");
    const land = path.join(inputDir, "site");
    fs.mkdirSync(land, { recursive: true });
    fs.writeFileSync(path.join(land, "index.html"), "<html></html>", "utf8");
    fs.writeFileSync(path.join(land, "pic.png"), ".", "utf8");
    fs.writeFileSync(path.join(land, "app.js"), 'const u = "pic.png?v=2";', "utf8");
    const r = checkRelativePathCacheBuster(inputDir);
    assert.equal(r.status, "failed");
    assert.ok(r.errors.some((e) => e.includes("pic.png")));
  });
});

describe("isRelativeLocalUnderLanding", () => {
  it("отличает внешнее от локального", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "chk-loc-"));
    const land = path.join(root, "landing");
    fs.mkdirSync(land, { recursive: true });
    fs.writeFileSync(path.join(land, "x.css"), "", "utf8");
    assert.equal(isRelativeLocalUnderLanding(land, "x.css?v=1"), true);
    assert.equal(isRelativeLocalUnderLanding(land, "https://a/x.css?v=1"), false);
    assert.equal(isRelativeLocalUnderLanding(land, "//a/x.css?v=1"), false);
  });
});
