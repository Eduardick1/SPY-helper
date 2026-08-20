const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawnSync } = require("child_process");

const repoRoot = path.join(__dirname, "..");
const testJs = path.join(repoRoot, "test.js");

describe("CLI test.js", () => {
  it("пустой каталог --input → код 1 и JSON ok:false", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "chk-cli-"));
    const r = spawnSync(process.execPath, [testJs, "--input", empty, "--json"], {
      encoding: "utf8",
      cwd: repoRoot,
    });
    assert.equal(r.status, 1, r.stderr + r.stdout);
    const j = JSON.parse(r.stdout);
    assert.equal(j.ok, false);
    assert.ok(Array.isArray(j.results));
  });

  it("--help завершается с кодом 0", () => {
    const r = spawnSync(process.execPath, [testJs, "--help"], {
      encoding: "utf8",
      cwd: repoRoot,
    });
    assert.equal(r.status, 0);
    assert.match(r.stdout + r.stderr, /input/);
  });
});
