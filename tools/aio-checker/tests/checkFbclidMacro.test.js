const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const os = require("os");
const checkFbclidMacro = require("../modules/checkFbclidMacro");

const AIO_OFFER_NAME_MACRO = "{{aio.visit.fields.offer_name.for_visitors}}";

describe("checkFbclidMacro (expectFormMacro)", () => {
  function fixture(config, files) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "chk-fb-"));
    fs.writeFileSync(path.join(root, "checker.config.json"), JSON.stringify(config), "utf8");
    const inputDir = path.join(root, "input");
    const land = path.join(inputDir, "landing");
    fs.mkdirSync(land, { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(land, name), content, "utf8");
    }
    return inputDir;
  }

  it("при expectFormMacro: true падает на {{link}} в index", () => {
    const inputDir = fixture(
      { expectFormMacro: true },
      { "index.html": `<html>{{form}}{{link}}${AIO_OFFER_NAME_MACRO}</html>` }
    );
    const r = checkFbclidMacro(inputDir);
    assert.equal(r.status, "failed");
    assert.ok(r.errors.some((e) => e.includes("{{link}}")));
  });

  it("при expectFormMacro: true падает на {offer} в index (формулировка про шаблон)", () => {
    const inputDir = fixture(
      { expectFormMacro: true },
      { "index.html": `<html>{{form}}{offer}${AIO_OFFER_NAME_MACRO}</html>` }
    );
    const r = checkFbclidMacro(inputDir);
    assert.equal(r.status, "failed");
    assert.ok(r.errors.some((e) => e.includes("{offer}") && e.includes("{{form}}")));
  });

  it("при expectFormMacro: false падает без {{link}}", () => {
    const inputDir = fixture(
      { expectFormMacro: false },
      { "index.html": `<html><body>ok</body>${AIO_OFFER_NAME_MACRO}</html>` }
    );
    const r = checkFbclidMacro(inputDir);
    assert.equal(r.status, "failed");
    assert.ok(r.errors.some((e) => e.includes("обязательный макрос {{link}}")));
  });

  it("при expectFormMacro: false проходит с {{link}} и без {{form}}", () => {
    const inputDir = fixture(
      { expectFormMacro: false },
      {
        "index.html": `<html><a href='{{link}}'>go</a>${AIO_OFFER_NAME_MACRO}</html>`,
      }
    );
    const r = checkFbclidMacro(inputDir);
    assert.equal(r.status, "passed");
  });

  it("при expectFormMacro: false падает при {{form}} даже если есть {{link}}", () => {
    const inputDir = fixture(
      { expectFormMacro: false },
      {
        "index.html": `<html>{{form}}<a>{{link}}</a>${AIO_OFFER_NAME_MACRO}</html>`,
      }
    );
    const r = checkFbclidMacro(inputDir);
    assert.equal(r.status, "failed");
    assert.ok(r.errors.some((e) => e.includes("Макрос {{form}} найден")));
  });

  it("при expectFormMacro: false учитывает {{link}} в index.php", () => {
    const inputDir = fixture(
      { expectFormMacro: false },
      {
        "index.html": "<html><body>placeholder</body></html>",
        "index.php": `<php><a href='{{link}}'>go</a>${AIO_OFFER_NAME_MACRO}</php>`,
      }
    );
    const r = checkFbclidMacro(inputDir);
    assert.equal(r.status, "passed");
  });

  it("падает, если в index нет {{aio.visit.fields.offer_name.for_visitors}}", () => {
    const inputDir = fixture(
      { expectFormMacro: false },
      { "index.html": "<html><a href='{{link}}'>go</a></html>" }
    );
    const r = checkFbclidMacro(inputDir);
    assert.equal(r.status, "failed");
    assert.ok(
      r.errors.some((e) => e.includes("{{aio.visit.fields.offer_name.for_visitors}}"))
    );
  });

  it("учитывает обязательный aio-макрос в index.php", () => {
    const inputDir = fixture(
      { expectFormMacro: false },
      {
        "index.html": "<html><a href='{{link}}'>go</a></html>",
        "index.php": `<?php echo '${AIO_OFFER_NAME_MACRO}'; ?>`,
      }
    );
    const r = checkFbclidMacro(inputDir);
    assert.equal(r.status, "passed");
  });

  it("не валится на {_fbclid} в этом модуле", () => {
    const inputDir = fixture(
      { expectFormMacro: false },
      {
        "index.html": `<html><a href='{{link}}'>go</a>{_fbclid}${AIO_OFFER_NAME_MACRO}</html>`,
      }
    );
    const r = checkFbclidMacro(inputDir);
    assert.equal(r.status, "passed");
  });
});
