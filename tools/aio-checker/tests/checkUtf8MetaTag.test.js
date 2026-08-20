const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const os = require("os");
const checkUtf8MetaTag = require("../modules/checkUtf8MetaTag");

function writeFixture(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "chk-utf8-"));
  const inputDir = path.join(root, "input");
  const land = path.join(inputDir, "landing");
  fs.mkdirSync(land, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(land, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content, "utf8");
  }
  return inputDir;
}

describe("checkUtf8MetaTag", () => {
  it("pass для charset=utf-8", () => {
    const inputDir = writeFixture({
      "index.html": `<!doctype html>
<html>
<head>
  <meta charset="UTF-8">
</head>
<body></body>
</html>`,
    });
    const r = checkUtf8MetaTag(inputDir);
    assert.equal(r.status, "passed");
    assert.equal(r.errors.length, 0);
  });

  it("pass для http-equiv варианта (атрибуты в разном порядке)", () => {
    const inputDir = writeFixture({
      "index.html": `<!doctype html>
<html>
<head>
  <meta content="text/html; charset=UTF-8" data-test="x" HTTP-EQUIV="Content-Type">
</head>
<body></body>
</html>`,
    });
    const r = checkUtf8MetaTag(inputDir);
    assert.equal(r.status, "passed");
  });

  it("fail для iso-8859-1", () => {
    const inputDir = writeFixture({
      "index.html": `<meta charset="iso-8859-1">`,
    });
    const r = checkUtf8MetaTag(inputDir);
    assert.equal(r.status, "failed");
    assert.ok(r.errors.some((e) => e.includes("iso-8859-1")));
  });

  it("fail для utf-16", () => {
    const inputDir = writeFixture({
      "index.html": `<meta http-equiv="Content-Type" content="text/html; charset=UTF-16">`,
    });
    const r = checkUtf8MetaTag(inputDir);
    assert.equal(r.status, "failed");
    assert.ok(r.errors.some((e) => e.toLowerCase().includes("utf-16")));
  });

  it("использует index.php, если index.html отсутствует", () => {
    const inputDir = writeFixture({
      "index.php": `<!doctype html>
<html><head><meta charset='utf-8'></head><body></body></html>`,
    });
    const r = checkUtf8MetaTag(inputDir);
    assert.equal(r.status, "passed");
  });
});
