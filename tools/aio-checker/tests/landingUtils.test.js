const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const os = require("os");
const {
  resolveLandingFolder,
  safeResolveUnderLanding,
  isPathInsideRoot,
  lineNumberAtIndex,
  linesForSubstring,
  formatLinesSuffix,
} = require("../modules/landingUtils");

describe("landingUtils", () => {
  it("safeResolveUnderLanding отклоняет выход за пределы корня", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "chk-land-"));
    fs.mkdirSync(path.join(root, "a", "b"), { recursive: true });
    assert.equal(safeResolveUnderLanding(root, ".."), null);
    assert.equal(safeResolveUnderLanding(root, "a/b/../../../etc/passwd"), null);
    assert.equal(safeResolveUnderLanding(root, "/absolute"), null);
    const ok = safeResolveUnderLanding(root, path.join("a", "b"));
    assert.ok(ok);
    assert.ok(fs.existsSync(ok));
  });

  it("isPathInsideRoot корректно определяет вложенность", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "chk-in-"));
    const inner = path.join(root, "x");
    fs.mkdirSync(inner);
    assert.equal(isPathInsideRoot(root, inner), true);
  });

  it("resolveLandingFolder: ошибка при нуле подпапок", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "chk-z-"));
    const r = resolveLandingFolder(root);
    assert.equal(r.ok, false);
  });

  it("resolveLandingFolder: успех при одной подпапке", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "chk-o-"));
    fs.mkdirSync(path.join(root, "site"));
    const r = resolveLandingFolder(root);
    assert.equal(r.ok, true);
    assert.match(r.landingFolder, /site$/);
  });

  it("lineNumberAtIndex и formatLinesSuffix", () => {
    const text = "a\nb\nc";
    assert.equal(lineNumberAtIndex(text, 0), 1);
    assert.equal(lineNumberAtIndex(text, 2), 2);
    assert.equal(lineNumberAtIndex(text, 4), 3);
    assert.match(formatLinesSuffix([1, 3]), /стр\. 1, 3/);
  });

  it("linesForSubstring находит строки вхождений", () => {
    const text = "x\nbad\ny\nbad";
    assert.deepEqual(linesForSubstring(text, "bad"), [2, 4]);
  });
});
