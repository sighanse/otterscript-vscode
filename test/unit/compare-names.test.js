// @ts-check
/**
 * @fileoverview Unit test for scripts/compare-names.js: the generated files'
 * order must not depend on the language of the computer that writes them.
 */

const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { it } = require("node:test");
const assert = require("node:assert/strict");

it("sorts names the same way whatever the computer's language", () => {
  const file = path.join(__dirname, "..", "..", "scripts", "compare-names.js");
  // Czech sorts `ch` after `h`, Norwegian `aa` after `z`.
  for (const locale of ["en_US.UTF-8", "cs_CZ.UTF-8", "nb_NO.UTF-8"]) {
    const { stdout } = spawnSync(process.execPath, ["-p", 'const { compareNames } = require(process.argv[1]); ["Zip", "Hash", "Aa", "Check", "Ab"].sort(compareNames).join()', file], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: locale },
    });
    assert.equal(stdout.trim(), "Aa,Ab,Check,Hash,Zip", locale);
  }
});
