// @ts-check
/**
 * @fileoverview Every script in scripts/ that can be run fails on an option it
 * doesn't know: a mistyped `--check` once made one rewrite its file instead.
 */

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const SCRIPTS = path.join(__dirname, "..", "..", "scripts");

describe("the options of scripts/", () => {
  const runnable = fs.readdirSync(SCRIPTS)
    .filter((name) => name.endsWith(".js") && fs.readFileSync(path.join(SCRIPTS, name), "utf8").startsWith("#!"));

  it("finds the scripts", () => assert.ok(runnable.includes("build.js") && runnable.length >= 7, runnable.join(", ")));

  for (const name of runnable) {
    it(`${name} rejects one it doesn't know`, () => {
      const { status, stderr } = spawnSync(process.execPath, [path.join(SCRIPTS, name), "--chek"], { encoding: "utf8" });
      assert.equal(status, 1);
      assert.match(stderr, /Unknown option '--chek'/);
    });
  }
});
