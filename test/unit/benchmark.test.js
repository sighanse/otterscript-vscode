// @ts-check
/**
 * @fileoverview Unit tests for test/benchmark/benchmark.js: which cases count
 * as slower, and the table.
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const { compare, formatTable } = require("../benchmark/benchmark.js");

describe("compare", () => {
  it("compares the fastest time of each copy", () => {
    assert.deepEqual(compare([{ check: 30 }, { check: 10 }], [{ check: 11 }, { check: 50 }]), [
      { name: "check", before: 10, after: 11, slower: false },
    ]);
  });

  it("reports a case that is clearly slower, not one within the noise", () => {
    /** @type {(before: number, after: number) => boolean} */
    const isSlower = (before, after) => compare([{ check: before }], [{ check: after }])[0].slower;
    assert.equal(isSlower(10, 20), true);
    assert.equal(isSlower(10, 12), false, "a small part more");
    assert.equal(isSlower(0.1, 0.9), false, "too short to matter");
    assert.equal(isSlower(20, 10), false, "faster");
  });

  it("doesn't call a feature the other commit lacks slower", () => {
    assert.deepEqual(compare([{ check: 10 }], [{ check: 10, format: 500 }])[1], {
      name: "format", before: undefined, after: 500, slower: false,
    });
  });
});

describe("formatTable", () => {
  it("has a row per case, with the change", () => {
    const table = formatTable(compare([{ check: 10, outline: 4 }], [{ check: 20, outline: 4, format: 3 }]), "v0.8.0");
    assert.deepEqual(table.split("\n"), [
      "| Case | v0.8.0 (ms) | This copy (ms) | Change |",
      "|---|---:|---:|---|",
      "| check | 10.0 | 20.0 | 2.00x ⚠️ slower |",
      "| outline | 4.0 | 4.0 | 1.00x |",
      "| format | - | 3.0 | new |",
    ]);
  });
});
