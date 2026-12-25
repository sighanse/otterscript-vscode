// @ts-check
/**
 * @fileoverview Unit tests for scripts/check-language-sync.js: comparing the
 * grammar's name lists with the docs tables, and rewriting them.
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const { badNamespaces, collectPatterns, compareList, expectedLists, rewriteGrammar } = require("../../scripts/check-language-sync.js");

const LISTS = expectedLists({
  scalarFunctionDocs: { Trim: { signature: "$Trim(text)" }, ToJson: { signature: "$ToJson(data)" }, Date: { signature: "$Date" } },
  vectorFunctionDocs: { Split: { signature: "@Split(a)" }, Range: { signature: "@Range(a)" } },
  mapFunctionDocs: { MapAdd: { signature: "%MapAdd(a)" }, FromJson: { signature: "%FromJson(a)" } },
  operationDocs: { "Build-Project": { namespace: "X" }, Exec: { namespace: null }, Build: { namespace: "DotNet" } },
});

/** A grammar with the four lists; the first rule has its keys the other way round. */
const GRAMMAR = `{
  "patterns": [
    { "match": "\\\\$(Trim|Old)\\\\(", "name": "support.function.variable.otterscript" },
    { "name": "support.function.vector.otterscript", "match": "@(Range|Split)\\\\(" },
    { "name": "support.function.map.otterscript",    "match": "%(FromJson|MapAdd)\\\\(" },
    { "name": "keyword.other.operation.otterscript", "match": "\\\\b(Exec|Build)\\\\b" }
  ]
}
`;

describe("check-language-sync", () => {
  it("leaves out variables, and namespaced operations without a dash", () => {
    assert.deepEqual(LISTS.map((list) => list.expected), [["Trim", "ToJson"], ["Split", "Range"], ["MapAdd", "FromJson"], ["Build-Project", "Exec"]]);
  });

  it("finds the names missing from the grammar, and those only it has", () => {
    const patterns = collectPatterns(JSON.parse(GRAMMAR), []);
    assert.deepEqual(LISTS.map((list) => compareList(patterns, list)), [
      { missing: ["ToJson"], stale: ["Old"] },
      { missing: [], stale: [] },
      { missing: [], stale: [] },
      { missing: ["Build-Project"], stale: ["Build"] },
    ]);
  });

  it("rewrites only the lists, longest name first, whatever the order of a rule's keys", () => {
    assert.equal(rewriteGrammar(GRAMMAR, LISTS), GRAMMAR
      .replace("(Trim|Old)", "(ToJson|Trim)")
      .replace("(Exec|Build)", "(Build-Project|Exec)"));
  });

  it("fails on a rule that is gone or has no list", () => {
    assert.throws(() => rewriteGrammar('{ "patterns": [] }', LISTS), /scope "support\.function\.variable\.otterscript" not found/);
    assert.throws(() => rewriteGrammar(GRAMMAR.replace("(Trim|Old)", "Trim"), LISTS), /could not parse/);
  });

  it("reports an entry with an unknown namespace, or none", () => {
    assert.deepEqual(badNamespaces({ t: { A: { namespace: null }, B: { namespace: "Known" }, C: { namespace: "Typo" }, D: {} } }, new Set(["Known"])), [
      't.C: "Typo"',
      "t.D: missing 'namespace'",
    ]);
  });
});
