// @ts-check
/**
 * @fileoverview Unit tests for scripts/generated-file.js.
 */

const { afterEach, beforeEach, describe, it, mock } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { runMain, updateGeneratedFile } = require("../../scripts/generated-file.js");

/** @type {string[]} */
let errors = [];
beforeEach(() => {
  errors = [];
  mock.method(console, "log", () => {});
  mock.method(console, "error", (/** @type {unknown} */ message) => { errors.push(String(message)); });
});
afterEach(() => mock.restoreAll());

describe("updateGeneratedFile", () => {
  const options = { sources: "its snapshot", command: "node update.js" };
  let folder = "";
  let file = "";
  beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), "otterscript-"));
    file = path.join(folder, "data.js");
  });
  afterEach(() => fs.rmSync(folder, { recursive: true }));

  it("writes the file", () => {
    assert.equal(updateGeneratedFile(file, "a\nb\n", options), 0);
    assert.equal(fs.readFileSync(file, "utf8"), "a\nb\n");
  });

  it("with check, accepts the same text in any line endings", () => {
    fs.writeFileSync(file, "a\r\nb\r\n");
    assert.equal(updateGeneratedFile(file, "a\nb\n", { ...options, check: true }), 0);
    assert.deepEqual(errors, []);
  });

  it("with check, reports a stale or missing file and leaves it alone", () => {
    assert.equal(updateGeneratedFile(file, "new", { ...options, check: true }), 1);
    assert.equal(fs.existsSync(file), false);
    fs.writeFileSync(file, "old");
    assert.equal(updateGeneratedFile(file, "new", { ...options, check: true }), 1);
    assert.equal(fs.readFileSync(file, "utf8"), "old");
    assert.match(errors[1], /data\.js is out of date with its snapshot\.\nRun: node update\.js$/);
  });
});

describe("runMain", () => {
  // The test runner's own exit code.
  const { exitCode } = process;
  afterEach(() => { process.exitCode = exitCode; });

  it("exits with main's code", async () => {
    await runMain(async () => 1);
    assert.equal(process.exitCode, 1);
  });

  it("exits with 1 and only the message of an error", async () => {
    process.exitCode = 0;
    await runMain(async () => { throw new Error("no network"); });
    assert.equal(process.exitCode, 1);
    assert.deepEqual(errors, ["no network"]);
  });
});
