const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const os = require("os");
const checkLegacyMacros = require("../modules/checkLegacyMacros");

function writeFixture(expectFormMacro, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "chk-leg-"));
  fs.writeFileSync(
    path.join(root, "checker.config.json"),
    JSON.stringify({ expectFormMacro })
  );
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

describe("checkLegacyMacros", () => {
  it("находит {offer} во вложенном файле", () => {
    const inputDir = writeFixture(false, {
      "index.html": "<html></html>",
      "css/a.css": "body{background:url({offer})}",
    });
    const r = checkLegacyMacros(inputDir);
    assert.equal(r.status, "failed");
    assert.ok(r.errors.some((e) => e.includes("a.css") && e.includes("{offer}")));
  });

  it("находит {_offer_value:brand_name}", () => {
    const inputDir = writeFixture(false, {
      "index.html": "<!-- {_offer_value:brand_name} -->",
    });
    const r = checkLegacyMacros(inputDir);
    assert.equal(r.status, "failed");
    assert.ok(r.errors.some((e) => e.includes("{_offer_value:brand_name}")));
  });

  it("при expectFormMacro не дублирует {offer} в index (проверка формы — отдельно)", () => {
    const inputDir = writeFixture(true, {
      "index.html": "<html>{offer}{{form}}</html>",
    });
    const r = checkLegacyMacros(inputDir);
    assert.equal(r.status, "passed");
    assert.equal(r.errors.length, 0);
  });

  it("при expectFormMacro: false ловит {offer} в index", () => {
    const inputDir = writeFixture(false, {
      "index.html": "{offer}",
    });
    const r = checkLegacyMacros(inputDir);
    assert.equal(r.status, "failed");
    assert.ok(r.errors.some((e) => e.includes("index.html")));
  });

  it("при expectFormMacro всё равно ловит {_offer_value:brand_name} в index", () => {
    const inputDir = writeFixture(true, {
      "index.html": "{{form}}{_offer_value:brand_name}",
    });
    const r = checkLegacyMacros(inputDir);
    assert.equal(r.status, "failed");
  });

  it("ловит устаревший {_fbclid}", () => {
    const inputDir = writeFixture(false, {
      "index.html": "<html>{_fbclid}</html>",
    });
    const r = checkLegacyMacros(inputDir);
    assert.equal(r.status, "failed");
    assert.ok(
      r.errors.some((e) => e.includes("запрещён устаревший макрос {_fbclid}"))
    );
  });

  it("не падает без {{aio.visit.fields.offer_name.for_visitors}}", () => {
    const inputDir = writeFixture(false, {
      "index.html": "<html></html>",
    });
    const r = checkLegacyMacros(inputDir);
    assert.equal(r.status, "passed");
  });
});
