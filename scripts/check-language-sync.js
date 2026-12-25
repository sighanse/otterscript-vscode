#!/usr/bin/env node
/**
 * check-language-sync.js
 *
 * Fails if either:
 *   1. the function/operation name lists baked into the TextMate grammar
 *      (syntaxes/otterscript.tmLanguage.json) have drifted out of sync with the
 *      authoritative docs tables in src/language-data.js, or
 *   2. any docs-table entry carries a `namespace` that is neither `null` nor a
 *      member of the `NAMESPACES` allowlist (src/namespaces.js, re-exported
 *      by language-data.js).
 *
 * Background: the grammar matches scalar, vector, and map functions and
 * operations with regex alternations, e.g.
 *
 *     "match": "\\$(ToJson|FromJson|...|PackageProperty)\\("
 *
 * These lists are generated from language-data.js (which includes Inedo's
 * generated reference) with `--write`; without it, the script checks that
 * they are current, so CI catches a list that wasn't regenerated.
 *
 * Each list is sorted longest name first, so a pattern such as
 * `\b(Build|Build-Project)\b` prefers the longer name. Operations without a
 * dash that belong to a namespace (`DotNet::Build`, `ProGet::Promote`) are
 * left out of the operations list: they are always written with their
 * namespace, and as plain words (`Build`, `Test`) they would color ordinary
 * text.
 *
 * Scope: call-style functions and operations only. Runtime *variables*
 * (entries whose `signature` has no `(` -- e.g. `$WorkingDirectory`,
 * `@AffectedPackages`) are matched by different grammar rules.
 *
 * Usage:
 *   node scripts/check-language-sync.js           exit 0 = in sync, 1 = drift
 *   node scripts/check-language-sync.js --write   regenerate the grammar lists
 */

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");

const { compareNames } = require("./compare-names");
const data = require("../src/language-data");

const GRAMMAR_PATH = path.join(__dirname, "..", "syntaxes", "otterscript.tmLanguage.json");

/** The `(a|b|c)` group of bare names in a grammar pattern. */
const NAME_LIST = /\(([\w:-]+(?:\|[\w:-]+)+)\)/;

/**
 * @typedef {{ name: string, match: string }} GrammarPattern
 * @typedef {Record<string, { signature?: string, namespace?: string | null }>} DocsTable
 *
 * One of the grammar's name lists: the scope of its pattern, and the names
 * the docs tables say it holds.
 * @typedef {{ label: string, scope: string, expected: string[] }} NameList
 */

/**
 * Recursively collect every {name, match} pattern in the grammar.
 * @param {any} node
 * @param {GrammarPattern[]} acc
 * @returns {GrammarPattern[]}
 */
function collectPatterns(node, acc) {
  if (Array.isArray(node)) {
    for (const item of node) collectPatterns(item, acc);
  } else if (node && typeof node === "object") {
    if (typeof node.name === "string" && typeof node.match === "string") {
      acc.push(node);
    }
    for (const value of Object.values(node)) collectPatterns(value, acc);
  }
  return acc;
}

/**
 * The grammar's pattern for a scope, with the names in its list.
 *
 * @param {GrammarPattern[]} patterns - From {@link collectPatterns}
 * @param {string} scope
 * @returns {{ match: string, names: string[] }}
 * @throws {Error} When the grammar has no such pattern, or it has no list
 */
function findNameList(patterns, scope) {
  const pattern = patterns.find((p) => p.name === scope);
  if (!pattern) throw new Error(`grammar scope "${scope}" not found -- did a rule get renamed or removed?`);
  const list = NAME_LIST.exec(pattern.match)?.[1];
  if (!list) throw new Error(`could not parse an alternation list out of "${scope}": ${pattern.match}`);
  return { match: pattern.match, names: list.split("|") };
}

/**
 * Bare name, no leading $/@ sigil and no namespace prefix.
 * @param {string} key
 * @returns {string}
 */
function bareName(key) {
  return key.replace(/^.*::/, "").replace(/^[$@]/, "");
}

/**
 * Docs-table entries that are call-style (signature contains "(").
 * @param {DocsTable} docsTable
 * @returns {string[]}
 */
function functionNames(docsTable) {
  return Object.entries(docsTable)
    .filter(([, entry]) => typeof entry.signature === "string" && entry.signature.includes("("))
    .map(([key]) => bareName(key));
}

/**
 * The operations the grammar colors: every entry except a dashless one that
 * belongs to a namespace (see the header).
 * @param {DocsTable} docsTable
 * @returns {string[]}
 */
function operationNames(docsTable) {
  return Object.entries(docsTable)
    .filter(([key, entry]) => key.includes("-") || entry.namespace === null)
    .map(([key]) => bareName(key));
}

/**
 * Longest name first, then alphabetically -- the order the grammar lists use.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function byLengthThenName(a, b) {
  return b.length - a.length || compareNames(a, b);
}

/**
 * The name lists the grammar must hold.
 *
 * @param {{ scalarFunctionDocs: DocsTable, vectorFunctionDocs: DocsTable, mapFunctionDocs: DocsTable, operationDocs: DocsTable }} tables
 * @returns {NameList[]}
 */
function expectedLists(tables) {
  return [
    {
      label: "scalar functions",
      scope: "support.function.variable.otterscript",
      expected: functionNames(tables.scalarFunctionDocs),
    },
    {
      label: "vector functions",
      scope: "support.function.vector.otterscript",
      expected: functionNames(tables.vectorFunctionDocs),
    },
    {
      label: "map functions",
      scope: "support.function.map.otterscript",
      expected: functionNames(tables.mapFunctionDocs),
    },
    {
      label: "operations",
      scope: "keyword.other.operation.otterscript",
      expected: operationNames(tables.operationDocs),
    },
  ];
}

/**
 * The grammar with its lists regenerated. Edits the file's text in place,
 * one pattern at a time, so the rest of the grammar keeps its formatting.
 *
 * @param {string} text - The grammar file's text
 * @param {NameList[]} lists
 * @returns {string}
 */
function rewriteGrammar(text, lists) {
  const patterns = collectPatterns(JSON.parse(text), []);
  for (const { scope, expected } of lists) {
    const { match } = findNameList(patterns, scope);
    const names = [...new Set(expected)].sort(byLengthThenName);
    // The pattern as the file writes it, which is found whatever the order
    // of the rule's keys.
    const written = JSON.stringify(match);
    if (text.split(written).length !== 2) throw new Error(`could not find the pattern of "${scope}" once in the grammar's text`);
    text = text.replace(written, () => JSON.stringify(match.replace(NAME_LIST, () => `(${names.join("|")})`)));
  }
  return text;
}

/**
 * Where a grammar list and the docs tables differ.
 *
 * @param {GrammarPattern[]} patterns - From {@link collectPatterns}
 * @param {NameList} list
 * @returns {{ missing: string[], stale: string[] }} `missing` from the
 *   grammar, and `stale` names only the grammar has
 */
function compareList(patterns, { scope, expected }) {
  const wanted = new Set(expected);
  const actual = new Set(findNameList(patterns, scope).names);
  return {
    missing: [...wanted].filter((n) => !actual.has(n)).sort(),
    stale: [...actual].filter((n) => !wanted.has(n)).sort(),
  };
}

/**
 * The entries whose `namespace` is neither null nor a known one: a typo, or
 * a new namespace that src/namespaces.js doesn't list yet.
 *
 * @param {Record<string, DocsTable>} tables
 * @param {ReadonlySet<string>} allowed
 * @returns {string[]} One message per entry
 */
function badNamespaces(tables, allowed) {
  /** @type {string[]} */
  const problems = [];
  for (const [tableName, table] of Object.entries(tables)) {
    for (const [key, { namespace }] of Object.entries(table)) {
      if (namespace === undefined) problems.push(`${tableName}.${key}: missing 'namespace'`);
      else if (namespace !== null && !allowed.has(namespace)) problems.push(`${tableName}.${key}: ${JSON.stringify(namespace)}`);
    }
  }
  return problems;
}

/**
 * Runs the command-line options described at the top of this file.
 *
 * @returns {void}
 */
function main() {
  const { values } = parseArgs({ options: { write: { type: "boolean" } } });
  const lists = expectedLists(data);
  let text = fs.readFileSync(GRAMMAR_PATH, "utf8");
  if (values.write) {
    text = rewriteGrammar(text, lists);
    fs.writeFileSync(GRAMMAR_PATH, text);
    console.log("Rewrote the grammar lists in syntaxes/otterscript.tmLanguage.json");
  }

  // After --write too: it says what the lists hold, and checks the namespaces.
  const patterns = collectPatterns(JSON.parse(text), []);
  let drift = false;
  for (const list of lists) {
    const { missing, stale } = compareList(patterns, list);
    if (!missing.length && !stale.length) {
      console.log(`ok  ${list.label} (${new Set(list.expected).size} entries in sync)`);
      continue;
    }
    drift = true;
    console.log(`DRIFT  ${list.label}  [${list.scope}]`);
    if (missing.length) console.log(`  in language-data.js but missing from the grammar alternation:\n    ${missing.join(", ")}`);
    if (stale.length) console.log(`  in the grammar alternation but not in language-data.js:\n    ${stale.join(", ")}`);
  }

  const bad = badNamespaces({
    operationDocs: data.operationDocs,
    scalarFunctionDocs: data.scalarFunctionDocs,
    vectorFunctionDocs: data.vectorFunctionDocs,
    mapFunctionDocs: data.mapFunctionDocs,
    variableDocs: data.variableDocs,
    keywordDocs: data.keywordDocs,
    syntaxDocs: data.syntaxDocs,
    // Same-named operations of other namespaces (`DotNet::Build`), keyed
    // `<namespace>::<name>` so a bad one is reported by both.
    operationVariants: Object.fromEntries(Object.entries(data.operationVariants)
      .flatMap(([name, forms]) => forms.map((form) => [`${form.namespace}::${name}`, form]))),
  }, data.NAMESPACES);
  if (bad.length) {
    drift = true;
    console.log("\nDRIFT  namespaces  [not null and not in NAMESPACES]");
    console.log(`  ${bad.join("\n  ")}`);
    console.log(`  allowed: ${[...data.NAMESPACES].join(", ")}`);
  }

  if (!drift) {
    console.log("\nlanguage data and grammar are in sync.");
    return;
  }
  console.log("\nlanguage-data.js and syntaxes/otterscript.tmLanguage.json are out of sync.");
  console.log(
    "Regenerate the grammar's name lists with `npm run update:grammar`, and/or fix\n" +
    "the namespace values above (or add the namespace to src/namespaces.js)."
  );
  process.exitCode = 1;
}

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}

module.exports = { badNamespaces, collectPatterns, compareList, expectedLists, rewriteGrammar };
