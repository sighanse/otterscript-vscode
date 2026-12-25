// @ts-check
/**
 * @fileoverview Unit tests for src/diagnostics.js: `updateDiagnostics` — every
 * check it emits, plus non-code masking, cross-line scan state, and the
 * languageId guard — and, at the end, the single checks it is built from.
 *
 * Requires the vscode stub before diagnostics.js (which pulls in vscode) loads.
 */

require("../vscode-stub");

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { makeDocument } = require("./fake-document");
const { assertLinearTime } = require("./timing");

const { DiagnosticSeverity, DiagnosticTag } = require("../vscode-stub");
const {
  checkMissingDollar,
  createUnbalancedDiagnostic,
  findDuplicateMapKeyDiagnosticsFromMasked,
  getDiagnosticCode,
  updateDiagnostics,
} = require("../../src/diagnostics.js");

/** The diagnostics context: settings left at their defaults. */
const ctx = {};

/**
 * Runs updateDiagnostics over `source` and returns the collected diagnostics
 * (an empty array when the collection is never written, e.g. the languageId
 * guard fires).
 *
 * @param {string} source
 * @param {string} [languageId]
 * @param {object} [extraCtx] - Added to the diagnostics context
 * @returns {any[]}
 */
function diagnose(source, languageId = "otterscript", extraCtx = {}) {
  const document = makeDocument(source, { languageId });
  /** @type {any[]} */
  let collected = [];
  const collection = /** @type {any} */ ({
    // Plain string codes, for comparing: the links are tested on their own.
    set: (/** @type {unknown} */ _uri, /** @type {any[]} */ issues) => {
      collected = issues.map((d) => Object.assign(d, { code: d.code.value }));
    },
  });
  updateDiagnostics(document, collection, { ...ctx, ...extraCtx });
  return collected;
}

/**
 * @param {string} source
 * @param {string} code
 * @param {object} [extraCtx] - Added to the diagnostics context
 * @returns {any[]}
 */
const only = (source, code, extraCtx) => diagnose(source, "otterscript", extraCtx).filter((d) => d.code === code);

// ============================================================
// languageId guard
// ============================================================

describe("updateDiagnostics — languageId guard", () => {
  it("does nothing for a non-otterscript document", () => {
    // `if x = 5` would yield missing-dollar + assignment-in-condition in an
    // OtterScript file; here the guard must short-circuit before anything runs.
    assert.deepEqual(diagnose("if x = 5", "plaintext"), []);
  });

  it("runs for an otterscript document", () => {
    assert.ok(diagnose("if x = 5").length > 0);
  });

  it("links each code to the README's table of codes", () => {
    /** @type {any[]} */
    let published = [];
    const collection = /** @type {any} */ ({ set: (/** @type {unknown} */ _uri, /** @type {any[]} */ issues) => { published = issues; } });
    updateDiagnostics(makeDocument("if x = 5"), collection, ctx);
    assert.ok(published.length > 0);
    for (const d of published) {
      assert.equal(typeof d.code.value, "string");
      assert.match(d.code.target.toString(), /^https:\/\/github\.com\/sighanse\/otterscript-vscode#turning-individual-diagnostics-off$/);
    }
  });
});

// ============================================================
// clean document
// ============================================================

describe("updateDiagnostics — clean document", () => {
  it("reports nothing for a valid script", () => {
    const src = [
      'Log-Information "starting";',
      "if $count > 0 {",
      "    set $result = $ToJson(%( ok: true ));",
      "    Log-Information $result;",
      "}",
      "foreach $s in @AllServers() {",
      "    Log-Information $s;",
      "}",
    ].join("\n");
    assert.deepEqual(diagnose(src), []);
  });
});

// ============================================================
// missing '$' in if conditions (integration through updateDiagnostics)
// ============================================================

describe("updateDiagnostics — missing '$'", () => {
  it("flags a bare variable in an if condition", () => {
    const [d] = only("if count == 0", "missing-dollar");
    assert.ok(d);
    assert.equal(d.severity, DiagnosticSeverity.Error);
    assert.equal(d.range.start.line, 0);
    assert.equal(d.range.start.character, 3);
  });

  it("does not flag when the variable is prefixed", () => {
    assert.deepEqual(only("if $count == 0", "missing-dollar"), []);
  });

  it("does not flag inside a comment", () => {
    assert.deepEqual(only("# if count == 0", "missing-dollar"), []);
  });
});

// ============================================================
// unbalanced braces / parens / brackets
// ============================================================

describe("updateDiagnostics — unbalanced symbols", () => {
  it("flags an unclosed brace at end of document", () => {
    const issues = diagnose("if $x {");
    assert.equal(issues.length, 1);
    assert.match(issues[0].message, /Unclosed brace\(s\): 1 '\{' not closed \(first at line 1, col 7\)/);
    assert.equal(issues[0].severity, DiagnosticSeverity.Error);
    assert.equal(issues[0].source, "OtterScript");
  });

  it("flags an unexpected closing bracket", () => {
    const issues = diagnose("foo ]");
    assert.equal(issues.length, 1);
    assert.match(issues[0].message, /Unexpected closing bracket: Extra '\]' at line 1, col 5/);
  });

  it("accepts balanced braces across lines", () => {
    assert.deepEqual(diagnose("if $x {\n}"), []);
  });

  it("counts multiple unclosed parens", () => {
    const issues = diagnose("$x = $Eval((1 + 2");
    assert.equal(issues.length, 1);
    assert.match(issues[0].message, /Unclosed parenthesis\(s\): 2 '\(' not closed/);
  });

  it("ignores brackets inside strings and comments", () => {
    assert.deepEqual(diagnose('$s = "{[(";  # )]}'), []);
  });
});

// ============================================================
// unknown scalar / vector functions
// ============================================================

describe("updateDiagnostics — unknown scalar function", () => {
  it("flags '$Foo(' when Foo is unknown", () => {
    const [d] = only('$r = $Frobnicate("x");', "unknown-scalar-function");
    assert.ok(d);
    assert.equal(d.message, "Unknown scalar function '$Frobnicate'");
    assert.equal(d.severity, DiagnosticSeverity.Warning);
    assert.equal(d.range.start.character, 6, "points at the name, past the '$'");
    assert.equal(d.range.end.character, 6 + "Frobnicate".length);
  });

  it("does not flag a known scalar function", () => {
    assert.deepEqual(only("$r = $ToJson($d);", "unknown-scalar-function"), []);
  });

  it("does not flag inside a string", () => {
    assert.deepEqual(only('Log-Information "$Frobnicate(x)";', "unknown-scalar-function"), []);
  });
});

describe("updateDiagnostics — unknown vector function", () => {
  it("flags '@Foo(' when Foo is unknown", () => {
    const [d] = only("set @v = @Nope();", "unknown-vector-function");
    assert.ok(d);
    assert.equal(d.message, "Unknown vector function '@Nope'");
    assert.equal(d.severity, DiagnosticSeverity.Warning);
  });

  it("does not flag a known vector function", () => {
    assert.deepEqual(only("foreach $s in @AllServers() { }", "unknown-vector-function"), []);
  });

  it("does not flag the @ form of sigil-polymorphic functions ($FromJson, $ListItem)", () => {
    assert.deepEqual(only("set @v = @FromJson($json);", "unknown-vector-function"), []);
    assert.deepEqual(only("set @v = @ListItem(@nested, 0);", "unknown-vector-function"), []);
  });
});

// ============================================================
// too many arguments
// ============================================================

describe("updateDiagnostics — too many arguments (Inedo's arity)", () => {
  it("accepts $Trim's optional characters to trim", () => {
    assert.deepEqual(only('$r = $Trim($a, "-", "_");', "too-many-arguments"), []);
  });

  it("allows the largest count of any product's form, and flags beyond it", () => {
    // ProGet takes (name, [default]); BuildMaster (packageName, packageProperty, [sourceName]).
    assert.deepEqual(only("$r = $PackageProperty($a, $b, $c);", "too-many-arguments"), []);
    assert.equal(only("$r = $PackageProperty($a, $b, $c, $d);", "too-many-arguments").length, 1);
  });

  it("no longer knows $Base64Encode / $Base64Decode, which Inedo doesn't have", () => {
    assert.equal(only("$r = $Base64Encode($a);", "unknown-scalar-function").length, 1);
    assert.equal(only("$r = $Base64Decode($a);", "unknown-scalar-function").length, 1);
  });
});

describe("updateDiagnostics — too many arguments", () => {
  it("flags a fixed-arity scalar function called with an extra argument", () => {
    const [d] = only("$r = $ToJson($a, $b);", "too-many-arguments");
    assert.ok(d);
    assert.equal(d.message, "'$ToJson' takes at most 1 argument, got 2.");
    assert.equal(d.severity, DiagnosticSeverity.Warning);
    assert.equal(d.range.start.character, 6, "points at the name, past the '$'");
    assert.equal(d.range.end.character, 6 + "ToJson".length);
  });

  it("flags a fixed-arity vector function called with an extra argument", () => {
    const [d] = only("$r = @Split($a, $b, $c, $d);", "too-many-arguments");
    assert.ok(d);
    assert.equal(d.message, "'@Split' takes at most 3 arguments, got 4.");
  });

  it("flags a fixed-arity map function called with an extra argument", () => {
    const [d] = only("set %m = %FromJson($a, $b);", "too-many-arguments");
    assert.ok(d);
    assert.equal(d.message, "'%FromJson' takes at most 1 argument, got 2.");
  });

  it("does not flag a call within the documented argument count", () => {
    assert.deepEqual(only("$r = $ToJson($a);", "too-many-arguments"), []);
    assert.deepEqual(only("$r = @Split($a, $b, $c);", "too-many-arguments"), []);
    assert.deepEqual(only("set %m = %ListItem(@x, 0);", "too-many-arguments"), []);
  });

  it("does not treat a %( map literal as a function call", () => {
    assert.deepEqual(only("set %m = %(a: 1, b: 2, c: 3);", "too-many-arguments"), []);
  });

  it("does not flag implicit-string juxtaposition as extra arguments", () => {
    // $a $b with no comma is ONE implicit-string argument, not two.
    assert.deepEqual(only("$r = $ToJson($a $b);", "too-many-arguments"), []);
  });

  it("does not flag a nested map/vector literal as multiple top-level arguments", () => {
    assert.deepEqual(
      only("$r = $ToJson(%( a: $x, b: $y ));", "too-many-arguments"),
      []
    );
  });

  it("does not flag a vararg function regardless of argument count", () => {
    assert.deepEqual(
      only("$r = $Coalesce($a, $b, $c, $d, $e);", "too-many-arguments"),
      []
    );
  });

  it("does not flag an unknown function (that check is owned by unknown-scalar-function)", () => {
    assert.deepEqual(only("$r = $Frobnicate($a, $b, $c);", "too-many-arguments"), []);
  });

  it("counts the arguments of deeply nested or unclosed calls in time linear in their length", () => {
    // Each call was once read to its `)` on its own: nested calls reread
    // their inner calls, and unclosed ones the rest of the document (each
    // input took the old code 9 s or more).
    for (const [source, expected] of /** @type {[string, number][]} */ ([
      ["$ToJson(".repeat(10000) + "$a, $b" + ")".repeat(10000), 1],
      ["$ToJson(".repeat(15000), 0],
    ])) {
      const found = assertLinearTime(() => only(source, "too-many-arguments"), `${source.slice(0, 10)}...`);
      assert.equal(found.length, expected, "only the innermost call has two arguments");
    }
  });
});

// ============================================================
// unknown operation
// ============================================================

describe("updateDiagnostics — unknown operation", () => {
  it("flags a dashed identifier that is not a known operation", () => {
    const [d] = only('Do-Something "arg";', "unknown-operation");
    assert.ok(d);
    assert.equal(d.message, "Unknown operation 'Do-Something'");
    assert.equal(d.severity, DiagnosticSeverity.Warning);
    assert.equal(d.range.start.character, 0);
    assert.equal(d.range.end.character, "Do-Something".length);
  });

  it("does not flag a known operation", () => {
    assert.deepEqual(only('Log-Information "hi";', "unknown-operation"), []);
    // PSCall2 isn't in Inedo's reference but is PSCall's own name.
    assert.deepEqual(only("PSCall2 MyScript;\nPSCall1 MyScript;", "unknown-operation"), []);
  });

  it("flags a dashed name with digits", () => {
    assert.equal(only('Copy-Files2 "x";', "unknown-operation")[0]?.message, "Unknown operation 'Copy-Files2'");
  });

  it("does not flag a non-dashed identifier", () => {
    assert.deepEqual(only('frobnicate "x";', "unknown-operation"), []);
  });

  it("does not flag inside a comment", () => {
    assert.deepEqual(only("# Do-Something here", "unknown-operation"), []);
  });

  it("checks only the statement's first word, so dashed names are not operations", () => {
    for (const source of [
      "set $my-var = 1;",
      "Log-Information ${my-var};",
      "set %m = %(my-key: 1);",
      "Log-Information $x[my-key];",
      "Log-Information (Text: x, Some-Param: y);",
      "Log-Information (\n    Some-Param: x\n);",
      "module My-Module {\n}",
      "call My-Module;",
      "Log-Information My-Arg;",
    ]) {
      assert.deepEqual(only(source, "unknown-operation"), [], source);
    }
  });

  it("knows every operation and function in Inedo's reference", () => {
    for (const source of [
      "Extract-ZipFile (Name: a.zip);",
      "Replace-Text (Include: *.txt, SearchText: a, ReplaceWith: b);",
      "Ensure-DscResource (Name: x);",
      "IIS::Ensure-AppPool (Name: x);",
      "set %m = %MapAdd(%m, k, v);",
    ]) {
      assert.deepEqual(diagnose(source).filter((d) => /^unknown-/.test(d.code)), [], source);
    }
  });

  it("still flags an unknown operation after ';', inside braces, or behind a known namespace", () => {
    assert.deepEqual(only('Log-Information "a"; Bogus-Op "b";', "unknown-operation").map((d) => d.range.start.character), [21]);
    assert.equal(only("if $a { Bogus-Op; }", "unknown-operation").length, 1);
    assert.equal(only("ProGet::Bogus-Op;", "unknown-operation").length, 1);
  });

  it("checks a very long line in time linear in its length", () => {
    // Each word's check once matched a `...$` regex against the whole line
    // before it, so this 100 KB line (minified, generated, or planted in a
    // repository) blocked the extension host for 9 s.
    const line = "word ".repeat(20000) + "Bogus-Op;";
    assert.deepEqual(assertLinearTime(() => only(line, "unknown-operation")), [], "not in operation position");
  });
});

// ============================================================
// assignment in condition / invalid operator
// ============================================================

describe("updateDiagnostics — assignment in condition", () => {
  it("flags a single '=' in an if", () => {
    const [d] = only("if $x = 5 { }", "assignment-in-condition");
    assert.ok(d);
    assert.match(d.message, /'=='/);
    assert.equal(d.severity, DiagnosticSeverity.Hint, "Otter accepts it, and Inedo's documentation uses it");
  });

  it("does not flag '==' in an if", () => {
    assert.deepEqual(only("if $x == 5 { }", "assignment-in-condition"), []);
  });

  it("does not flag '=' outside an if", () => {
    assert.deepEqual(only("set $x = 5;", "assignment-in-condition"), []);
  });

  it("checks only the condition, not a body on the same line", () => {
    assert.deepEqual(only("if $Debug { set $Level = 2; }", "assignment-in-condition"), []);
    const found = only("if $a = 1 { set $b = 2; }", "assignment-in-condition");
    assert.deepEqual(found.map((d) => d.range.start.character), [6]);
  });

  it("treats a braced variable as part of the condition", () => {
    const src = "if ${my var} = 1 {\n}";
    assert.deepEqual(only(src, "assignment-in-condition").map((d) => d.range.start.character), [src.indexOf("= 1")]);
  });
});

describe("updateDiagnostics — missing $ and literals", () => {
  it("takes true, false and null in any casing for literals", () => {
    for (const literal of ["true", "True", "FALSE", "Null"]) assert.deepEqual(only(`if ${literal} == $a { }`, "missing-dollar"), [], literal);
  });
});

describe("updateDiagnostics — invalid logical operator", () => {
  it("flags a single '&' in an if", () => {
    const [d] = only("if $a & $b { }", "invalid-operator");
    assert.ok(d);
    assert.match(d.message, /Invalid logical operator '&'\. Use '&&'/);
  });

  it("flags a single '|' in an if", () => {
    assert.equal(only("if $a | $b { }", "invalid-operator").length, 1);
  });

  it("does not flag '&&' or '||'", () => {
    assert.deepEqual(only("if $a && $b || $c { }", "invalid-operator"), []);
  });
  it("checks only the condition, not a body on the same line", () => {
    assert.deepEqual(only("if $a { Log-Information $b & $c; }", "invalid-operator"), []);
  });
});

// ============================================================
// incorrect 'for' usage
// ============================================================

describe("updateDiagnostics — incorrect 'for' usage", () => {
  it("flags 'for i = 1 to 10'", () => {
    const [d] = only("for $i = 1 to 10 { }", "incorrect-for-usage");
    assert.ok(d);
    assert.match(d.message, /Use 'foreach' for loops/);
    assert.equal(d.range.start.character, 0);
    assert.equal(d.range.end.character, 3);
  });

  it("flags 'for x in list'", () => {
    assert.equal(only("for $x in @list { }", "incorrect-for-usage").length, 1);
  });

  it("does not flag 'foreach'", () => {
    assert.deepEqual(only("foreach $x in @list { }", "incorrect-for-usage"), []);
  });

  it("flags a loop over a dashed variable name", () => {
    assert.equal(only("for $item-name in @list { }", "incorrect-for-usage").length, 1);
  });

  it("reports the keyword's real position whatever its case", () => {
    const [d] = only("  For $i = 1 to 10 { }", "incorrect-for-usage");
    assert.ok(d);
    assert.equal(d.range.start.character, 2);
    assert.equal(d.range.end.character, 5);
  });

  it("does not flag context-binding 'for server'", () => {
    assert.deepEqual(only('for server "web" { }', "incorrect-for-usage"), []);
  });
});

// ============================================================
// duplicate map key (integration through updateDiagnostics)
// ============================================================

describe("updateDiagnostics — duplicate map key", () => {
  it("flags a repeated key in a %( ) literal", () => {
    const [d] = only("$m = %( a: 1, a: 2 );", "duplicate-map-key");
    assert.ok(d);
    assert.match(d.message, /Duplicate key 'a'/);
    assert.equal(d.severity, DiagnosticSeverity.Warning);
  });

  it("does not flag map-shaped text inside a comment", () => {
    assert.deepEqual(only("$m = %( a: 1 ); # a: 2, a: 3", "duplicate-map-key"), []);
  });
});

// ============================================================
// non-code masking + cross-line scan state
// ============================================================

describe("updateDiagnostics — masking & cross-line state", () => {
  it("ignores every check inside a single-line string", () => {
    const src = 'Log-Information "$Bad( Frobnicate::X Do-Nope if x = 5";';
    assert.deepEqual(diagnose(src), []);
  });

  it("ignores everything inside a '#' line comment", () => {
    assert.deepEqual(diagnose("# $Bad( Frobnicate::X Do-Nope"), []);
  });

  it("carries a block comment across lines", () => {
    const masked = diagnose(["/* open", "$Bogus(", "Frobnicate::X", "*/"].join("\n"));
    assert.deepEqual(masked, []);
    // sanity: the same token is flagged when NOT in a comment
    assert.equal(only("$Bogus(", "unknown-scalar-function").length, 1);
  });

  it("carries a swim-string across lines", () => {
    const src = ["$s = >>", "$Bogus( here", "Frobnicate::Y", ">> ;"].join("\n");
    assert.deepEqual(diagnose(src), []);
  });
});

// ============================================================
// unknown "Namespace::" qualifier
// ============================================================

describe("template tags after a lone quote in the text", () => {
  it("are seen whole, not only their closing half", () => {
    for (const source of [
      "<% $a %>\n<a title=\"one\ntwo\"> <% if $x == 1 {\n%>\nyes\n<% } %>",
      "<% $a %>\nPipe 5\" long <% if $x == 1 {\n%>\nyes\n<% } %>",
    ]) assert.deepEqual(only(source, "template-unexpected-close"), [], source);
  });
});

describe("module calls", () => {
  const DEPLOY = "module Deploy<$Server, $Port = 80, out $Result>\n{\n}\n";
  let version = 1;
  /**
   * The module-call diagnostics, as `code severity [text] message`.
   *
   * @param {string} source
   * @param {any} [modules] - What `listKnownModules` returns
   * @param {string} [uri] - The document's
   * @returns {string[]}
   */
  const callIssues = (source, modules = [], uri = "file:///calls.otter") => {
    const document = makeDocument(source, { uri, version: version++ });
    /** @type {any[]} */
    let issues = [];
    updateDiagnostics(document, /** @type {any} */ ({ set: (/** @type {any} */ _uri, /** @type {any[]} */ found) => { issues = found; } }), ctx, () => modules);
    return issues
      .filter((d) => ["unknown-module", "unknown-argument", "missing-required-argument"].includes(getDiagnosticCode(d)))
      .map((d) => `${getDiagnosticCode(d)} ${d.severity} [${document.getText(d.range)}] ${d.message}`);
  };
  /**
   * A module of another workspace file.
   *
   * @param {string} name
   * @param {any[] | null} [params]
   */
  const elsewhere = (name, params = []) => ({ name, params, uri: { toString: () => "file:///lib.otter" }, range: null });

  it("accepts a call that matches the declaration, in any case and order", () => {
    assert.deepEqual(callIssues(`${DEPLOY}call Deploy(Server: a);\ncall deploy(port: 1, SERVER: "b", Result => $r);\ncall Deploy($x);`), []);
    assert.deepEqual(callIssues("module Plain\n{\n}\ncall Plain;\ncall Plain();"), []);
  });

  it("missing-required-argument: a parameter without a default, with or without parentheses", () => {
    const [bare, empty, ...rest] = callIssues(`${DEPLOY}call Deploy;\ncall Deploy();`);
    assert.match(bare, /^missing-required-argument .*\[Deploy\] The call of module 'Deploy' is missing its required argument 'Server'\.$/);
    assert.equal(empty, bare);
    assert.deepEqual(rest, []);
    assert.equal(only(`${DEPLOY}call Deploy;`, "missing-required-argument")[0].severity, DiagnosticSeverity.Warning);
  });

  it("unknown-argument: any name the module doesn't declare, a typo counting as the parameter it looks like", () => {
    const issues = callIssues(`${DEPLOY}call Deploy(Sever: a, Colour: b);`);
    assert.equal(issues.length, 2, issues.join("\n"));
    assert.match(issues[0], /\[Sever\] Module 'Deploy' has no parameter 'Sever'\. Did you mean 'Server'\?$/);
    assert.match(issues[1], /\[Colour\] Module 'Deploy' has no parameter 'Colour'\.$/);
    assert.equal(only(`${DEPLOY}call Deploy(Sever: a);`, "unknown-argument")[0].severity, DiagnosticSeverity.Warning);
  });

  it("unknown-module: only when a declared module has a similar name, as a hint", () => {
    const [issue] = callIssues(`${DEPLOY}call Deplyo(Server: a);`);
    assert.match(issue, /^unknown-module .*\[Deplyo\] No file in the workspace declares a module 'Deplyo'\. Did you mean 'Deploy'\?$/);
    assert.equal(only(`${DEPLOY}call Deplyo;`, "unknown-module")[0].severity, DiagnosticSeverity.Hint);
    assert.deepEqual(callIssues(`${DEPLOY}call SomethingElse(a: 1);`), []);
    assert.deepEqual(callIssues("call Deplyo;"), [], "no module to compare it with");
    assert.deepEqual(callIssues("module Deploy-Web1\n{\n}\ncall Deploy-Web2;"), [], "a numbered sibling is no typo");
  });

  it("checks calls of another file's module, once the workspace is indexed", () => {
    const source = "call Remote(Nmae: 1);\ncall Remtoe(Name: 1);";
    const remote = elsewhere("Remote", [{ name: "Name", sigil: "$", direction: "in", optional: false }]);
    assert.equal(callIssues(source, [remote]).length, 2);
    assert.deepEqual(callIssues(source, null), [], "not indexed yet");
    assert.deepEqual(callIssues(source, []), [], "not declared in the workspace");
  });

  it("asks for the workspace's modules only when a call needs them", () => {
    let asked = 0;
    const check = (/** @type {string} */ source) => updateDiagnostics(makeDocument(source), /** @type {any} */ ({ set() {} }), ctx, () => { asked++; return []; });
    check(`${DEPLOY}call Deploy(Server: a);\nLog-Information "call Other;";`);
    assert.equal(asked, 0);
    check(`${DEPLOY}call Other;`);
    assert.equal(asked, 1);
  });

  it("goes by the file's own text, not by what the index still has of it", () => {
    const source = "module Newer\n{\n}\ncall Olds;";
    const old = elsewhere("Old");
    assert.equal(callIssues(source, [old], "file:///main.otter").length, 1, "another file's module");
    assert.deepEqual(callIssues(source, [old], old.uri.toString()), [], "its own, since renamed");
  });

  it("reports nothing it can't be sure of", () => {
    for (const source of [
      "call Raft::Deplyo;", // in a raft, which isn't in the workspace
      "call Raft::Deploy;",
      "module Deploy\n{\n}\ncall Deploy;", // declared twice, with other parameters
      "Log-Information please call Deplyo;",
      "# call Deplyo;\nLog-Information \"call Deplyo;\";",
      "call Deploy(Sever: a", // not closed yet
    ]) assert.deepEqual(callIssues(DEPLOY + source), [], source);
    assert.deepEqual(callIssues("module Half<$A, B>\n{\n}\ncall Half(C: 1);"), [], "a parameter list it can't read");
    assert.deepEqual(callIssues("call Twice(X: 1);", [elsewhere("Twice"), elsewhere("Twice")]), [], "declared in two files");
  });

  it("checks the calls in a template's tags, not the text it writes", () => {
    assert.equal(callIssues("<%\nmodule Deploy\n{\n}\ncall Deplyo;\n%>\n{ call Deplyo; }").length, 1);
  });

  it("leaves out a call with the name on the next line, which nothing else finds either", () => {
    const deploy = elsewhere("Deploi");
    assert.deepEqual(callIssues(`${DEPLOY}call\n  Deploi(Path: 1);`, [deploy]), []);
  });

  it("stays fast with many unknown modules called and many known", () => {
    const known = Array.from({ length: 2000 }, (_, i) => elsewhere(`Module-${i.toString(36)}-abcdefgh`));
    const source = Array.from({ length: 2000 }, (_, i) => `call Mdule-${i.toString(36)}-zbcdefgh;`).join("\n");
    assertLinearTime(() => callIssues(source, known));
  });

  it("takes time in proportion to the number of calls", () => {
    const source = `${DEPLOY}${"call Deploy(Server: $f(1, 2), Port: 3);\n".repeat(8000)}`;
    assert.deepEqual(assertLinearTime(() => callIssues(source)), []);
  });
});

describe("updateDiagnostics — unknown namespace", () => {
  /** @param {string} source */
  const namespaceIssues = (source) => only(source, "unknown-namespace");

  it("knows every namespace Inedo's public extensions declare, in any case", () => {
    for (const ns of ["GitHub", "jira", "NuGet", "MSBuild", "WindowsSDK", "DevEnv", "SqlServer", "Kubernetes", "AzureDevOps", "npm"]) {
      assert.deepEqual(namespaceIssues(`${ns}::Do-Thing;`), [], ns);
    }
  });

  it("knows BuildMaster's own namespaces", () => {
    for (const source of ["DB::Backup-Database;", "Packages::Attach-Package;", "System::Backup-Application;"]) {
      assert.deepEqual(namespaceIssues(source), [], source);
    }
  });

  it("accepts InedoCore:: before an operation without a namespace, as Core::", () => {
    for (const source of ["InedoCore::Exec testcommand;", "inedocore::Sleep 5;", "InedoCore::Send-Email(To: a, Subject: b);"]) {
      assert.deepEqual(namespaceIssues(source), [], source);
      assert.deepEqual(only(source, "unknown-operation"), [], source);
    }
    assert.equal(only("InedoCore::Bogus-Op;", "unknown-operation").length, 1);
    assert.equal(only('InedoCore::Copy-Files(From: "a");', "missing-required-argument").length, only('Core::Copy-Files(From: "a");', "missing-required-argument").length);
  });

  it("knows an operation in any casing, and checks its arguments", () => {
    for (const source of ["log-information test;", "LOG-DEBUG x;", "Core::log-warning x;", "dotnet::build x;"]) {
      assert.deepEqual(only(source, "unknown-operation"), [], source);
    }
    assert.equal(only("log-informaton test;", "unknown-operation").length, 1);
    const [d] = only('copy-files(\n  From: "a"\n);', "missing-required-argument");
    assert.equal(d.message, "'copy-files' is missing its required argument 'To'.");
  });

  it("checks operations only under namespaces whose operations are documented", () => {
    // No Kubernetes operation is documented; ProGet's and the built-ins are.
    assert.deepEqual(only("Kubernetes::Ensure-Thing;", "unknown-operation"), []);
    assert.equal(only("ProGet::Bogus-Op;", "unknown-operation").length, 1);
    assert.equal(only("Bogus-Op;", "unknown-operation").length, 1);
  });

  it("flags an unknown %Name( map function, but not a %( map literal or a known one", () => {
    const [d] = only("set %m = %Frob(1);", "unknown-map-function");
    assert.equal(d.message, "Unknown map function '%Frob'");
    assert.deepEqual(only("set %m = %(a: 1);\nset %n = %FromJson('{}');\nset %o = %MapAdd(%m, b, 2);", "unknown-map-function"), []);
  });

  it("hints at an operation call without a required argument", () => {
    const [d] = only('Copy-Files(\n  From: "a",\n  Include: @("*")\n);', "missing-required-argument");
    assert.equal(d.message, "'Copy-Files' is missing its required argument 'To'.");
    assert.equal(d.severity, DiagnosticSeverity.Hint);
    assert.deepEqual(only('Copy-Files(From: "a", to: "b");', "missing-required-argument"), [], "names ignore case");
    assert.deepEqual(only('Copy-Files("a");', "missing-required-argument"), [], "a positional argument: unknown which");
    assert.deepEqual(only('Log-Information "x";\ncall Copy-Files(From: "a");', "missing-required-argument"), [], "a module call");
    // A raft-qualified module call whose raft is named like a namespace.
    for (const code of ["missing-required-argument", "unknown-argument"]) {
      assert.deepEqual(only('Log-Information "x";\ncall Jira::Create-Issue(Titel: "x");', code), [], `a raft's module call: ${code}`);
    }
    // Same-named operations of different namespaces: the namespace picks
    // one; without it, only what every one requires is.
    assert.deepEqual(only('GitHub::Create-Issue(Title: "x");\nDotNet::Build(Project: "a.csproj");\nBuild(Configuration: "Release");', "missing-required-argument"), []);
    assert.equal(only('Jira::Create-Issue(Title: "x");', "missing-required-argument")[0]?.message, "'Create-Issue' is missing its required argument 'Type'.");
    assert.equal(only('DevEnv::Build(Configuration: "Release");', "missing-required-argument")[0]?.message, "'Build' is missing its required argument 'ProjectFile'.");
  });

  it("checks the arguments of deeply nested or unclosed operation calls in time linear in their length", () => {
    // As for functions: each call was read to its `)` on its own, and each
    // positional argument's text again (each input took the old code 10 s
    // or more).
    for (const [source, expected] of /** @type {[string, number][]} */ ([
      // Only the innermost, empty call misses To: the others have a
      // positional argument, which could be it.
      ["Copy-Files(".repeat(8000) + ")".repeat(8000), 1],
      ["Copy-Files(From: ".repeat(8000) + "a" + ")".repeat(8000), 8000],
      ["Copy-Files(".repeat(12000), 0],
    ])) {
      const found = assertLinearTime(() => only(source, "missing-required-argument"), `${source.slice(0, 12)}...`);
      assert.equal(found.length, expected, source.slice(0, 20));
    }
  });

  it("doesn't check an operation's arguments behind a namespace none of its forms has", () => {
    assert.deepEqual(only('Kubernetes::Copy-Files(From: "a");', "missing-required-argument"), []);
  });

  it("reads an output capture (`Name => $x`) as a named argument", () => {
    assert.equal(only("Get-Http(ResponseBody => $body);", "missing-required-argument")[0]?.message,
      "'Get-Http' is missing its required argument 'Url'.", "not taken for a positional argument");
    assert.equal(only("Get-Http(Url: $u, ResponseBdy => $body);", "unknown-argument")[0]?.message,
      "'ResponseBdy' isn't a documented argument of 'Get-Http'. Did you mean 'ResponseBody'?");
  });

  it("hints at an argument name that looks misspelt, and doesn't call its intended one missing", () => {
    const [d] = only('Copy-Files(Fomr: "a", To: "b", Frobnicate: 1);', "unknown-argument");
    assert.equal(d.message, "'Fomr' isn't a documented argument of 'Copy-Files'. Did you mean 'From'?");
    assert.equal(d.severity, DiagnosticSeverity.Hint);
    assert.deepEqual([d.range.start.character, d.range.end.character], [11, 15]);
    assert.deepEqual(only('Copy-Files(From: "a", Too: "b");', "missing-required-argument"), [], "'Too' stands for 'To'");
    assert.deepEqual(only('Copy-Files(From: "a", to: "b");', "unknown-argument"), [], "names ignore case");
    // A namespace's own arguments: DotNet::Build's `Project` is no typo of DevEnv's `ProjectFile`.
    assert.deepEqual(only('DotNet::Build(Project: "a.csproj");\nBuild(Project: "a.csproj");', "unknown-argument"), []);
  });

  it("flags a module declared twice in one file, pointing at the first", () => {
    const [d] = only("module Greet {\n}\nmodule greet {\n}\nmodule Other {\n}", "duplicate-module");
    assert.equal(d.message, "A module named 'greet' is already declared in this file.");
    assert.equal(d.range.start.line, 2);
    assert.equal(d.relatedInformation[0].location.range.start.line, 0);
  });

  it("flags too few arguments, using the [optional] markers and the most lenient form", () => {
    const [d] = only("set $s = $Substring($x);", "too-few-arguments");
    assert.equal(d.message, "'$Substring' needs at least 2 arguments, got 1.");
    assert.deepEqual(only("set $s = $Substring($x, 1);\nset $t = $Substring($x, 1, 2);", "too-few-arguments"), []);
    // A lone string argument (blank once strings are masked) still counts.
    assert.deepEqual(only('set $l = $ToLower("HELLO");\nset $m = $ToLower(\n  "x" # why\n);', "too-few-arguments"), []);
    assert.equal(only("set $l = $ToLower( # nothing\n);", "too-few-arguments").length, 1);
    // ProGet's $PackageProperty(name, [default]) next to BuildMaster's three-argument form.
    assert.deepEqual(only("set $p = $PackageProperty(Name);", "too-few-arguments"), []);
    // A vararg tail never makes a call too long.
    assert.deepEqual(only("set $p = $PathCombine(a, b, c, d, e);", "too-many-arguments"), []);
  });

  it("flags a qualifier whose namespace is not known", () => {
    const issues = namespaceIssues("Frobnicate::Do-Thing xyz;");
    assert.equal(issues.length, 1);
    assert.equal(issues[0].message, "Unknown namespace 'Frobnicate'");
    assert.equal(issues[0].severity, DiagnosticSeverity.Warning);
    assert.equal(issues[0].source, "OtterScript");
    assert.equal(issues[0].range.start.line, 0);
    assert.equal(issues[0].range.start.character, 0);
    assert.equal(issues[0].range.end.character, "Frobnicate".length);
  });

  it("does not flag a known namespace", () => {
    assert.deepEqual(namespaceIssues("ProGet::Create-Directory foo (Path: bar);"), []);
  });

  it("does not flag a known namespace written in a different case", () => {
    assert.deepEqual(namespaceIssues("proget::Install-Package (Name: x);"), []);
  });

  it("does not flag a raft-qualified module call ('call Raft::Module')", () => {
    assert.deepEqual(namespaceIssues("call MyRaft::DeployApp;"), []);
  });

  it("does not flag text inside a string literal", () => {
    assert.deepEqual(namespaceIssues('Log-Information "see Bogus::Thing for details";'), []);
  });

  it("flags each distinct unknown namespace on a line", () => {
    const issues = namespaceIssues("Windoze::Sign-Exe (); Frob::Do ();");
    assert.deepEqual(issues.map((d) => d.message).sort(), [
      "Unknown namespace 'Frob'",
      "Unknown namespace 'Windoze'",
    ]);
  });

  it("does not also report the operation half of an unknown-namespace qualifier", () => {
    assert.deepEqual(diagnose("Frobnicate::Do-Thing xyz;").map((d) => d.code), ["unknown-namespace"]);
  });

  it("still reports an unknown operation under a known namespace", () => {
    const codes = diagnose("ProGet::Totally-Made-Up ();").map((d) => d.code);
    assert.ok(codes.includes("unknown-operation"));
    assert.ok(!codes.includes("unknown-namespace"));
  });
});

// ============================================================
// text-template (<% ... %>) structural checks  (phase 1)
// ============================================================

describe("template tags after text that looks like a string or comment", () => {
  it("checks the tags after an apostrophe, on its line and on later ones", () => {
    assert.deepEqual(diagnose("<% if $a == 1 { %>\nIt's here <% end %>\n").map((d) => d.code).sort(), ["template-end-keyword", "unbalanced-symbol"]);
    assert.deepEqual(diagnose("<% if $a == 1 { %>\nIt's here\n<% end %>\n").map((d) => d.code).sort(), ["template-end-keyword", "unbalanced-symbol"]);
  });

  it("reports nothing in a valid template with apostrophes", () => {
    assert.deepEqual(diagnose("<% if $a == 1 { %>\nIt's $PackageName's <% if $b == 'x' { %>first<% } %>\nDon't\n<% } %>\n"), []);
  });

  it("checks the tags after a URL, a heading and an HTML element", () => {
    for (const text of ["https://example.com ", "## Title ", "<b>x</b> ", "<% $x %><b>y</b> "]) {
      assert.equal(only(`<% if $a == 1 { %>\n${text}<% end %>\n`, "template-end-keyword").length, 1, text);
    }
  });

  it("still leaves out a tag in quoted literal text, and '%>' in a tag's string or comment", () => {
    assert.deepEqual(diagnose('<% $x = "a %> b"; /* %> */ %>\n"use <% end %> here"\n$x'), []);
  });
});

describe("updateDiagnostics - template <% %> structural checks", () => {
  /** @param {string} src */
  const msgs = (src) => diagnose(src).map((d) => d.message);
  /** @param {string} src */
  const codes = (src) => diagnose(src).map((d) => d.code);

  it("does not run any template check on a document with no tags", () => {
    // `<% ... %>` only inside a string -> not template-aware -> plain scan.
    assert.deepEqual(diagnose('set $t = "<% foreach $x in @y { %>";\nLog-Information $t;'), []);
  });

  it("blanks the literal text between tags (no false unknown-function / brace noise)", () => {
    const src = [
      "{",
      '  "items": [',
      "    <% foreach %p in @AffectedPackages { %>",
      '    { "type": "TextBlock", "text": $ToJson(%p.Name) }',
      "    <% } %>",
      "  ]",
      "}",
    ].join("\n");
    assert.deepEqual(diagnose(src), []);
  });

  it("flags <% end %> and offers the } quick-fix code", () => {
    const ds = diagnose("<% foreach $p in @x { %>a<% end %>");
    const end = ds.find((d) => d.code === "template-end-keyword");
    assert.ok(end);
    assert.match(end.message, /<% end %>/);
    assert.equal(end.severity, DiagnosticSeverity.Warning);
  });

  it("flags every <% endfoo %> spelling", () => {
    for (const kw of ["end", "endif", "endfor", "endforeach", "endwhile", "ENDIF"]) {
      assert.ok(
        diagnose(`<% if $x { %>a<% ${kw} %>`).some((d) => d.code === "template-end-keyword"),
        kw
      );
    }
  });

  it("flags a block opener with no brace", () => {
    assert.ok(diagnose("<% if !$p.Last %>,<% } %>").some((d) => d.code === "template-missing-brace"));
    assert.ok(diagnose("<% foreach $p in @x %>").some((d) => d.code === "template-missing-brace"));
    assert.ok(diagnose("<% while $x %>").some((d) => d.code === "template-missing-brace"));
    assert.ok(diagnose('<% for server "web" %>').some((d) => d.code === "template-missing-brace"));
  });

  it("does not flag a well-formed block opener or closer", () => {
    assert.equal(codes("<% foreach $p in @x { %>").filter((c) => c === "template-missing-brace").length, 0);
    assert.equal(codes("<% if $x { %>").filter((c) => c === "template-missing-brace").length, 0);
    assert.equal(codes('<% for server "web" { %>').filter((c) => c === "template-missing-brace").length, 0);
    assert.equal(codes("<% } %>").filter((c) => c === "template-missing-brace").length, 0);
    assert.equal(codes("<% } else { %>").filter((c) => c === "template-missing-brace").length, 0);
    assert.equal(codes("<% iffy $x %>").filter((c) => c === "template-missing-brace").length, 0);
  });

  it("flags a block opener with no brace when the tag spans multiple lines", () => {
    const src = ["<%", "foreach $p in @x", "%>"].join("\n");
    const d = only(src, "template-missing-brace")[0];
    assert.ok(d);
    // The keyword lives on line 1 (0-based), where it actually appears.
    assert.equal(d.range.start.line, 1);
    assert.equal(d.range.start.character, src.split("\n")[1].indexOf("foreach"));
  });

  it("flags <% end %> when the tag spans multiple lines", () => {
    const src = ["<% if $x { %>", "a", "<%", "end", "%>"].join("\n");
    const d = only(src, "template-end-keyword")[0];
    assert.ok(d);
    assert.equal(d.range.start.line, 3);
  });

  it("does not flag a well-formed multi-line block opener", () => {
    const src = ["<%", "foreach $p in @x {", "%>"].join("\n");
    assert.equal(codes(src).filter((c) => c === "template-missing-brace").length, 0);
  });

  it("leaves bare 'for i = ...' misuse to the incorrect-for-usage check", () => {
    const cs = codes("<% for i = 1 to 10 %>");
    assert.ok(cs.includes("incorrect-for-usage"));
    assert.ok(!cs.includes("template-missing-brace"));
  });

  it("flags a stray %> with no matching <%", () => {
    // needs a real tag elsewhere so the doc is template-aware
    assert.ok(msgs("oops %> then <% $x %>").some((m) => /Unexpected '%>'/.test(m)));
  });

  it("flags an unclosed <% among complete tags", () => {
    const ds = diagnose(["<% if $x { %>", "text", "<% foreach $p in @y {"].join("\n"));
    assert.ok(ds.some((d) => /Unclosed template tag/.test(d.message)));
  });

  it("still runs the ordinary code checks inside a tag body", () => {
    // missing '$' in a template-embedded if condition
    assert.ok(diagnose("<% if count == 5 { %>x<% } %>").some((d) => d.code === "missing-dollar"));
  });
});

// ============================================================
// template/expression mode mixing  (phase 2, check 4)
// ============================================================

describe("updateDiagnostics - template-in-expression", () => {
  /** @param {string} src */
  const has = (src) => diagnose(src).some((d) => d.code === "template-in-expression");

  it("flags a <% opened inside an unclosed $Func( / %( / @( in literal text", () => {
    assert.ok(has('"x": $ToJson(%( a: 1 <% $y %> ))'));
    assert.ok(has('"x": $Eval( <% $y %> )'));
    assert.ok(has('"x": @( 1, <% $y %> )'));
  });

  it("does not flag a <% loop inside a JSON array or object", () => {
    const src = ['"items": [', "<% foreach $p in @x { %>", "  ,{ }", "<% } %>", "]"].join("\n");
    assert.equal(diagnose(src).filter((d) => d.code === "template-in-expression").length, 0);
  });

  it("reports once per stuck region, not on every following tag", () => {
    const src = ["$ToJson(%(", "<% foreach $p in @x { %>", "a", "<% } %>", "))"].join("\n");
    assert.equal(diagnose(src).filter((d) => d.code === "template-in-expression").length, 1);
  });
});

// ============================================================
// diagnostics reach $ expressions embedded directly in literal template text
// ============================================================
// A ProGet webhook body is almost entirely literal JSON text with `$Func(...)`
// calls embedded directly in it (no <% %> wrapper needed -- see
// strings-and-literals.md). Before this, maskOutsideTemplateTags() blanked
// ALL literal text uniformly, so a typo'd function name or a wrong argument
// count in exactly this position -- where the real logic of a template lives
// -- was invisible. Each src below needs a real <% %> pair elsewhere so
// documentUsesTemplateTags() puts the document in template-aware mode at all.

describe("updateDiagnostics - $ expressions embedded in literal template text", () => {
  it("flags an unknown scalar function embedded in literal text", () => {
    const src = ['{ "v": $Frobnicate($x) }', "<% if $ok { %>", "<% } %>"].join("\n");
    const [d] = only(src, "unknown-scalar-function");
    assert.ok(d);
    assert.equal(d.message, "Unknown scalar function '$Frobnicate'");
  });

  it("flags too many arguments on a call embedded in literal text", () => {
    const src = ['{ "v": $ToJson($x, $y) }', "<% if $ok { %>", "<% } %>"].join("\n");
    const [d] = only(src, "too-many-arguments");
    assert.ok(d);
    assert.equal(d.message, "'$ToJson' takes at most 1 argument, got 2.");
  });

  it("does not flag a known function within its documented argument count", () => {
    const src = ['{ "v": $ToJson($x $y) }', "<% if $ok { %>", "<% } %>"].join("\n");
    assert.deepEqual(only(src, "unknown-scalar-function"), []);
    assert.deepEqual(only(src, "too-many-arguments"), []);
  });

  it("does not flag plain literal text around an embedded call", () => {
    const src = [
      '{ "label": "Affected packages:", "value": $ToJson(%p.Name) }',
      "<% foreach %p in @AffectedPackages { %>",
      "<% } %>",
    ].join("\n");
    assert.deepEqual(diagnose(src), []);
  });
});

// ============================================================
// Adaptive Card checks are wired into updateDiagnostics, gated on templateAware
// ============================================================
// Deeper coverage of the check itself lives in test/unit/adaptivecard.test.js;
// this just confirms updateDiagnostics actually calls it (with `text`, inside
// the templateAware branch) and the diagnostic reaches the collection.

describe("updateDiagnostics - Adaptive Card checks", () => {
  it("flags an unknown Adaptive Card type when the document is template-aware", () => {
    const src = [
      '{ "type": "AdaptiveCard", "version": "1.2", "body": [ { "type": "TextBlok" } ] }',
      "<% if $ok { %>",
      "<% } %>",
    ].join("\n");
    const [d] = only(src, "adaptivecard-unknown-type");
    assert.ok(d);
    assert.equal(d.message, "Unknown Adaptive Card type 'TextBlok'.");
  });

  it("does not run at all when the document is not template-aware (no real <% %>)", () => {
    // No <% %> anywhere -- documentUsesTemplateTags() is false, so
    // updateDiagnostics never calls findAdaptiveCardDiagnostics, even though
    // this text alone would otherwise trigger it.
    const src = '{ "type": "AdaptiveCard", "version": "1.2", "body": [ { "type": "TextBlok" } ] }';
    assert.deepEqual(only(src, "adaptivecard-unknown-type"), []);
  });
});

describe("updateDiagnostics - JSON in a template's literal output", () => {
  it("warns at the first JSON syntax problem of a template", () => {
    const [d, ...rest] = only('<% set $x = 1; %>\n{\n  "a": 1\n  "b": $ToJson($x)\n}', "template-json-syntax");
    assert.equal(rest.length, 0);
    assert.equal(d.severity, DiagnosticSeverity.Warning);
    assert.equal(d.message, "Expected ',' or '}' after the property's value.");
    assert.deepEqual([d.range.start.line, d.range.start.character, d.range.end.line, d.range.end.character], [3, 2, 3, 5]);
  });

  it("checks only a template, whose literal output starts as JSON", () => {
    assert.deepEqual(only('{ "a": 1 "b": 2 }', "template-json-syntax"), [], "no tags: OtterScript, not a template");
    assert.deepEqual(only("<% set $x = 1; %>\nHello $x, { this is prose", "template-json-syntax"), []);
  });

  it("finds nothing in the webhook sample", () => {
    const fs = require("node:fs");
    const text = fs.readFileSync(require("node:path").join(__dirname, "..", "sample-webhook-template.otter"), "utf8");
    assert.deepEqual(only(text, "template-json-syntax"), []);
  });
});

// ============================================================
// implicit-string juxtaposition inside %( ) / @( ) is VALID -- not a diagnostic
// ============================================================
// Phase 2 shipped a "missing-operator" check flagging `%( v: $a $b )` as two
// operands with no `+`. Per Inedo's own docs (executionengine/otterscript/
// strings-and-literals.md): "there is no need for things like string
// concatenation: just put the variables next to each other ... and they will
// be evaluated at runtime as expected." An implicit string is delimited by a
// comma / right-paren / right-brace / semicolon -- exactly a map value or
// vector element position -- so `$a $b` there is ONE implicit-string value
// (concatenated at runtime), not a parse error. The check was removed; these
// tests pin that such code stays clean.

describe("updateDiagnostics - implicit-string juxtaposition (not a diagnostic)", () => {
  it("does not flag adjacent $/@ tokens inside a map value or vector element", () => {
    for (const src of [
      "$m = %( v: $a $b );",
      "@v = @( $a $b );",
      "@v = @( $a $b $c );",
      "$m = %( v: $a + $b $c );",
      "$m = %( a: $x, b: $y );",
      "$m = %( k: $a );",
      "$m = %( v: $ToJson($a), w: 1 );",
    ]) {
      assert.deepEqual(diagnose(src).map((d) => d.code), [], src);
    }
  });
});

// ============================================================
// checkMissingDollar
// ============================================================

/** The literal words an `if` condition may use bare. */
const LITERALS = new Set(["true", "false", "null"]);

describe("checkMissingDollar", () => {
  it("flags a bare variable on the left of an if comparison", () => {
    const diag = checkMissingDollar("if x == 5", 0, LITERALS);
    assert.ok(diag, "expected a diagnostic");
    assert.equal(diag.code, "missing-dollar");
    assert.equal(diag.source, "OtterScript");
    assert.equal(diag.severity, DiagnosticSeverity.Error);
    assert.match(diag.message, /\$x/);
    assert.equal(diag.range.start.line, 0);
    assert.equal(diag.range.start.character, 3, "points at 'x'");
    assert.equal(diag.range.end.character, 4);
  });

  it("returns null when the variable already has a '$'", () => {
    assert.equal(checkMissingDollar("if $x == 5", 0, LITERALS), null);
  });

  it("returns null for boolean/null literals", () => {
    assert.equal(checkMissingDollar("if true == 1", 0, LITERALS), null);
    assert.equal(checkMissingDollar("if null != 1", 0, LITERALS), null);
  });

  it("returns null for non-if lines", () => {
    assert.equal(checkMissingDollar("set $x = 5", 0, LITERALS), null);
    assert.equal(checkMissingDollar("foreach $s in @servers", 0, LITERALS), null);
  });

  it("sees through leading parentheses", () => {
    const diag = checkMissingDollar("if (count > 3", 0, LITERALS);
    assert.ok(diag);
    assert.equal(diag.range.start.character, 4, "points past '('");
    assert.equal(diag.range.end.character, 9);
  });

  it("accounts for leading indentation and reports the given line index", () => {
    const diag = checkMissingDollar("    if ready == false", 7, LITERALS);
    assert.ok(diag);
    assert.equal(diag.range.start.line, 7);
    assert.equal(diag.range.start.character, 7);
  });

  it("handles the various comparison operators", () => {
    for (const op of ["=", "==", "!=", "<", ">", "<=", ">="]) {
      assert.ok(checkMissingDollar(`if x ${op} 1`, 0, LITERALS), `operator ${op}`);
    }
  });
});

// ============================================================
// findDuplicateMapKeyDiagnosticsFromMasked
// ============================================================

describe("findDuplicateMapKeyDiagnosticsFromMasked", () => {
  /** @param {string} src */
  const run = (src) => findDuplicateMapKeyDiagnosticsFromMasked(makeDocument(src), src);

  it("reports the second occurrence of a repeated top-level key", () => {
    const src = "%( a: 1, b: 2, a: 3 )";
    const diags = run(src);
    assert.equal(diags.length, 1);
    assert.equal(diags[0].code, "duplicate-map-key");
    assert.equal(diags[0].source, "OtterScript");
    assert.equal(diags[0].severity, DiagnosticSeverity.Warning);
    assert.match(diags[0].message, /Duplicate key 'a'/);
    // range points at the duplicate 'a', i.e. the second one
    assert.equal(diags[0].range.start.character, src.lastIndexOf("a"));
  });

  it("does not report when every key is unique", () => {
    assert.deepEqual(run("%( a: 1, b: 2, c: 3 )"), []);
  });

  it("ignores keys nested inside a child map", () => {
    // inner 'a' is nested; only the outer 'a' repeats
    const diags = run("%( a: 1, b: %( a: 9 ), a: 2 )");
    assert.equal(diags.length, 1);
    assert.match(diags[0].message, /Duplicate key 'a'/);
  });

  it("reports a duplicate inside a map nested in another map", () => {
    const src = "%( x: %( a: 1, a: 2 ) )";
    const diags = run(src);
    assert.equal(diags.length, 1);
    assert.equal(diags[0].range.start.character, src.lastIndexOf("a"));
  });

  it("checks deeply nested or unclosed maps in time linear in their length", () => {
    // Each `%(` was once scanned to its `)` on its own: nested maps rescanned
    // their whole body, and unclosed ones the rest of the document (each
    // input took the old code 6 s or more).
    for (const src of ["%( a: ".repeat(15000) + ")".repeat(15000), "%(".repeat(50000)]) {
      assert.deepEqual(assertLinearTime(() => run(src), `${src.slice(0, 10)}...`), []);
    }
  });

  it("reports nested maps' duplicates outer map first, and none for an unclosed map", () => {
    const src = "%( a: %( b: 1, b: 2 ), a: 3 ) %( c: 1, c: 2";
    assert.deepEqual(run(src).map((d) => [d.message, d.range.start.character]), [
      ["Duplicate key 'a' in map expression.", src.indexOf("a: 3")],
      ["Duplicate key 'b' in map expression.", src.lastIndexOf("b")],
    ]);
  });

  it("reports duplicates independently per map expression", () => {
    const diags = run("x = %( a: 1, a: 2 ); y = %( b: 1, b: 2 )");
    assert.equal(diags.length, 2);
    assert.deepEqual(diags.map((d) => d.message).sort(), [
      "Duplicate key 'a' in map expression.",
      "Duplicate key 'b' in map expression.",
    ]);
  });

  it("accepts dashes in key names", () => {
    assert.equal(run("%( my-key: 1, my-key: 2 )").length, 1);
  });

  it("reports a third occurrence too", () => {
    assert.equal(run("%( a: 1, a: 2, a: 3 )").length, 2);
  });

  it("does not crash on an unclosed '%(' (no matching ')')", () => {
    assert.deepEqual(run("$m = %( a: 1, a: 2"), []);
  });
});

// ============================================================
// createUnbalancedDiagnostic
// ============================================================

describe("createUnbalancedDiagnostic", () => {
  const doc = makeDocument("line one\nline two three");

  it("describes unclosed openers", () => {
    const d = createUnbalancedDiagnostic(2, 0, "{", "}", "brace", doc);
    assert.ok(d);
    assert.match(d.message, /Unclosed brace\(s\): 2 '\{' not closed \(first at line 1, col 1\)/);
    assert.equal(d.severity, DiagnosticSeverity.Error);
    assert.equal(d.source, "OtterScript");
  });

  it("describes an unexpected closer (negative count)", () => {
    const d = createUnbalancedDiagnostic(-1, 9, "(", ")", "parenthesis", doc);
    assert.ok(d);
    assert.match(d.message, /Unexpected closing parenthesis: Extra '\)' at line 2, col 1/);
  });

  it("returns null when balanced", () => {
    assert.equal(createUnbalancedDiagnostic(0, 0, "{", "}", "brace", doc), null);
  });
});

// ============================================================
// getDiagnosticCode
// ============================================================

describe("getDiagnosticCode", () => {
  it("normalizes string / {value} / number / missing", () => {
    assert.equal(getDiagnosticCode(/** @type {any} */ ({ code: "missing-dollar" })), "missing-dollar");
    assert.equal(getDiagnosticCode(/** @type {any} */ ({ code: { value: "x", target: {} } })), "x");
    assert.equal(getDiagnosticCode(/** @type {any} */ ({ code: 42 })), "42");
    assert.equal(getDiagnosticCode(/** @type {any} */ ({ code: undefined })), "");
    assert.equal(getDiagnosticCode(/** @type {any} */ ({})), "");
  });
});

// ============================================================
// with directives and await
// ============================================================

describe("updateDiagnostics — with directives and await", () => {
  /**
   * Each diagnostic of `code` in `source` as `line:start-end`.
   *
   * @param {string} source
   * @param {string} code
   * @returns {string[]}
   */
  const where = (source, code) => only(source, code).map((d) => `${d.range.start.line}:${d.range.start.character}-${d.range.end.character}`);

  it("unknown-with-directive: a name not in the grammar, as a warning", () => {
    const [d] = only("with retyr=3 {\n}", "unknown-with-directive");
    assert.equal(d.severity, DiagnosticSeverity.Warning);
    assert.match(d.message, /^Unknown execution directive 'retyr': a 'with' block takes retry, timeout, executionPolicy, async, lock, isolation, credentials\.$/);
    assert.deepEqual(where("with retyr=3, timeout=5 {\n}", "unknown-with-directive"), ["0:5-10"]);
  });

  it("knows every directive of the grammar, in any casing", () => {
    const source = "with retry=3, timeout=30, executionPolicy=always, async=a, lock=!b, isolation, credentials=c {\n}\nwith RETRY=1, Async, Lock, executionpolicy=ONCHANGE {\n}";
    assert.deepEqual(diagnose(source).map((d) => d.code), []);
  });

  it("invalid-with-directive-value: a value the directive doesn't take", () => {
    assert.deepEqual(where("with executionPolicy=sometimes, retry=many, timeout=1.5 {\n}", "invalid-with-directive-value"), ["0:21-30", "0:38-42", "0:52-55"]);
    assert.equal(only("with retry=many {\n}", "invalid-with-directive-value")[0].message, "'many' isn't a value 'retry' takes: retry=<integer>.");
  });

  it("invalid-with-directive-value: a missing value, or one on isolation", () => {
    assert.deepEqual(where("with retry, timeout= , isolation=yes {\n}", "invalid-with-directive-value"), ["0:5-10", "0:12-19", "0:23-36"]);
    assert.equal(only("with retry {\n}", "invalid-with-directive-value")[0].message, "'retry' needs a value: retry=<integer>.");
    assert.equal(only("with isolation=yes {\n}", "invalid-with-directive-value")[0].message, "'isolation' takes no value.");
  });

  it("accepts a variable, a quoted number, and async or lock without a token", () => {
    assert.deepEqual(diagnose('with retry=$n, timeout="30", executionPolicy=$policy, async, lock {\n}').map((d) => d.code), []);
  });

  it("does not flag a value with a trailing comment in a multi-line header", () => {
    assert.deepEqual(diagnose("with retry=3 # retry failures\n{\n}").map((d) => d.code), []);
    assert.deepEqual(diagnose("with timeout=30 // a note\n{\n}").map((d) => d.code), []);
  });

  it("unknown-await-token: an await whose token no async block in the file starts, as a hint", () => {
    const source = "with async=build {\n}\nawait build;\nawait BUILD;\nawait deploy;\nawait;";
    assert.deepEqual(where(source, "unknown-await-token"), ["4:6-12"]);
    const [d] = only(source, "unknown-await-token");
    assert.equal(d.severity, DiagnosticSeverity.Hint);
    assert.equal(d.message, "No 'with async=deploy' block in this file: 'await deploy;' waits only for the blocks with that token.");
  });

  it("checks no await token when an async token is a variable", () => {
    assert.deepEqual(only("with async=$token {\n}\nawait deploy;", "unknown-await-token"), []);
  });

  it("checks nothing in strings, comments or a template's literal text", () => {
    assert.deepEqual(diagnose('# with retyr=3 {\nset $s = "with retyr=3 { }";\nLog-Information $s;\nawait # deploy\n;').map((d) => d.code), []);
    assert.deepEqual(only("<% with retyr=3 { %>\nwith retyr=3 { }\n<% } %>", "unknown-with-directive").length, 1, "only the tag's");
  });
});

describe("updateDiagnostics — escapes and unquoted text", () => {
  /** @param {string} source */
  const codes = (source) => diagnose(source).map((d) => d.code);

  it("takes a backslash before a closing quote for text: the escape character is the backtick", () => {
    assert.deepEqual(codes('Copy-Files\n(\n    From: "C:\\A\\",\n    To: "D:\\B\\"\n);'), []);
    assert.deepEqual(codes("Copy-Files(From: 'C:\\A\\', To: 'D:\\B\\');"), []);
    assert.deepEqual(codes('Copy-Files(From: "say `"(`"", To: "b");'), []);
  });

  it("still checks the lines after a path that ends in a backslash", () => {
    assert.deepEqual(codes('Ensure-Directory "C:\\T\\";\nEnsure-Direktory "x";'), ["unknown-operation"]);
  });

  it("doesn't take a script for a template because of such a path", () => {
    assert.deepEqual(codes('Ensure-Directory "C:\\T\\";\nEnsure-Direktory "<% %>";'), ["unknown-operation"]);
  });

  it("keeps a backslash-escaped quote in a template's JSON in its string", () => {
    assert.deepEqual(codes('{\n  "a": "say \\"<% x\\" ok",\n  "b": "$PackageName"\n}\n<% if $x { %>\n<% } %>'), []);
  });

  it("takes an apostrophe in unquoted text for text", () => {
    assert.deepEqual(codes("Exec\n(\n    FileName: x.exe,\n    Arguments: it's fine\n);"), []);
    assert.deepEqual(codes("Log-Information Don't stop;\nEnsure-Direktory x;"), ["unknown-operation"]);
    assert.deepEqual(codes("if $Compare($a, ==, 'x') || $b=='(' {\n}"), []);
  });

  it("knows an escaped template tag, also one closed on a later line", () => {
    assert.deepEqual(codes("<% if $x { %>\nWrite <`% x %> here, or <`%\n%>.\n<% } %>"), []);
    assert.deepEqual(codes("<% if $x { %>\n<`% a %> %>\n<% } %>"), ["template-unexpected-close"], "one closer for each");
  });

  it("flags an unknown namespace only on an operation, not in a value", () => {
    assert.deepEqual(codes("ProGet::Get-Package\n(\n    From: global::Creds, Source: feed::internal\n);").filter((c) => c === "unknown-namespace"), []);
    assert.deepEqual(only("Exec\n(\n    FileName:\n        global::Creds,\n    Arguments: x\n);", "unknown-namespace"), []);
    assert.equal(only("{ Frobnicate::Do-Thing a; }", "unknown-namespace").length, 1);
  });
});

describe("updateDiagnostics — statements out of place", () => {
  /**
   * Each diagnostic of `code` in `source` as `line:start-end`.
   *
   * @param {string} source
   * @param {string} code
   * @returns {string[]}
   */
  const where = (source, code) => only(source, code).map((d) => `${d.range.start.line}:${d.range.start.character}-${d.range.end.character}`);

  it("misplaced-global: a global declaration after another statement, or in a block", () => {
    assert.deepEqual(where("##AH:UseTextMode\nglobal $a = 1;\nglobal @b = @(1);\nset $x = 1;\nglobal $c = 2;", "misplaced-global"), ["4:0-6"]);
    assert.deepEqual(where("{\n  global $c = 2;\n}", "misplaced-global"), ["1:2-8"]);
    assert.equal(only("warn;\nglobal $c = 2;", "misplaced-global")[0].severity, DiagnosticSeverity.Error, "Otter rejects the script");
  });

  it("misplaced-global: leaves set global, a module declared before it, strings and comments alone", () => {
    assert.deepEqual(where('# global $a\nmodule M {\n  warn;\n}\nglobal ${my var} = "x;";\nset global $b = 1;\nset $c = "\nglobal $d";', "misplaced-global"), []);
  });

  it("nested-lock: a lock in a locked block, however deep", () => {
    assert.deepEqual(where("with lock=a {\n  if $x {\n    with retry=2, lock {\n    }\n  }\n}", "nested-lock"), ["2:18-22"]);
    assert.deepEqual(where("with lock=a {\n}\nwith lock=b {\n  with retry=2 {\n  }\n}", "nested-lock"), []);
    assert.deepEqual(where("with lock=a {\n  module M {\n    with lock=b {\n    }\n  }\n}", "nested-lock"), [], "a module runs where it's called");
  });

  it("break-outside-loop: break and continue without a foreach around them", () => {
    assert.deepEqual(where("foreach $a in @b {\n  if $a == 1 { continue; } else { break; }\n}\nbreak;\nif $x { continue; }", "break-outside-loop"), ["3:0-5", "4:8-16"]);
    assert.deepEqual(where("foreach server in @s\n{\n  try { break; } catch { continue; }\n}", "break-outside-loop"), []);
    assert.deepEqual(where("module M {\n  break;\n}", "break-outside-loop"), [], "its call may be in a loop");
    assert.deepEqual(where("Log-Information break;\nset $x = ${break};", "break-outside-loop"), []);
  });

  it("orphaned-block: an else without its if, or a catch without its try", () => {
    assert.deepEqual(where("else { }", "orphaned-block"), ["0:0-4"]);
    assert.deepEqual(where("if $a {\n}\nwarn;\nelse {\n}", "orphaned-block"), ["3:0-4"]);
    assert.deepEqual(where("if $a { } else { } else { }", "orphaned-block"), ["0:19-23"], "a second else");
    assert.deepEqual(where("try { } else { }\nif $a { } catch { }", "orphaned-block"), ["0:8-12", "1:10-15"], "each other's");
    assert.deepEqual(where("if $a {\n  warn;\nelse {\n}\n}", "orphaned-block"), ["2:0-4"], "the '}' before it is missing");
    assert.deepEqual(where("foreach $a in @b { } catch { }", "orphaned-block"), ["0:21-26"]);
    const [d] = only("catch { }", "orphaned-block");
    assert.equal(d.message, "'catch' without a 'try' block right before it.");
    assert.equal(d.severity, DiagnosticSeverity.Error, "Otter rejects the script");
  });

  it("orphaned-block: leaves whole statements alone, whatever stands between their blocks", () => {
    for (const source of [
      "if $a { } else { }",
      "if $a\n{\n}\n# why\nelse\n{\n  if $b { warn; } else { try { } catch { } }\n}",
      "if $a { } else if $b { } else { }",
      "try { warn } /* } */ catch { error; }",
      "IF $a { } Else { }",
      "if ${a b} { } else { }",
      "module M {\n  if $a { } else { }\n}\nif $a { } else { }",
      "Log-Information else { };",
      'set $x = "else {";',
    ]) assert.deepEqual(where(source, "orphaned-block"), [], source);
    assert.deepEqual(where("if $a { } } else { }", "orphaned-block"), [], "unbalanced already");
    assert.deepEqual(where("set $x = 1\nif $a { } else { }", "orphaned-block"), [], "only a ';' is missing");
  });

  it("checks no template, where only if and foreach work", () => {
    assert.deepEqual(diagnose("<% foreach $a in @b { %>$a<% if $a == 1 { break; } %><% } %><% break; %>").map((d) => d.code), []);
  });

  it("orphaned-block: checks no text that may be a template", () => {
    const source = "See http://a.b/<% if $a { %>\nx; y\n<% } else { %>\nz\n<% } %>";
    assert.deepEqual(where(source, "orphaned-block"), []);
  });

  it("survives unmatched braces and takes time linear in the nesting", () => {
    assert.deepEqual(where("}}}\nglobal $a = 1;", "break-outside-loop"), []);
    const source = "with lock=a {\n  foreach $i in @l { break; }\n".repeat(20000);
    assert.equal(assertLinearTime(() => only(source, "nested-lock")).length, 19999);
  });
});

describe("updateDiagnostics — a name that is also part of the keyword before it", () => {
  /**
   * @param {string} source
   * @param {string} code
   * @returns {number[]}
   */
  const columns = (source, code) => only(source, code).map((d) => d.range.start.character);

  it("marks the name, not the keyword", () => {
    assert.deepEqual(columns("if i == 1 { }", "missing-dollar"), [3]);
    assert.deepEqual(columns("if ( f == 1) { }", "missing-dollar"), [5]);
    assert.deepEqual(columns("module mod { }\nmodule mod { }", "duplicate-module"), [7]);
  });
});

describe("updateDiagnostics — keywords in any casing, as Otter accepts them", () => {
  const KEYWORDS = /(?<![\w$@%-])(?:if|else|foreach|with|module|call|global|set|try|catch|break|await|async|lock|raise-error)(?![\w-])/g;
  /** @param {string} source */
  const found = (source) => diagnose(source).map((d) => `${d.code}@${d.range.start.line}:${d.range.start.character}`).sort();

  for (const source of [
    "if x == 1 { }",
    "if $a = 1 { }",
    "if $a & $b { }",
    "warn;\nglobal $x = $x;",
    "with lock=a {\n  with lock=b { }\n}",
    "break;",
    "foreach $a in @b { break; }",
    "module M<$a> { break; }\ncall M;\ncall M(b: 1, a: 2);",
    "module M { }\nmodule M { }",
    "module Deploy { }\ncall Deplyo;",
    "set $x = 1;\ncall Raft::Other;",
    "set $x = 1;\ncall Other;",
    "with retyr=3 { }",
    "with async=build { }\nawait biuld;",
    "if $a { } else { }\ntry { } catch { }\nelse { }",
    'raise-error "x";',
  ]) {
    it(source.replaceAll("\n", " "), () => {
      const expected = found(source);
      assert.deepEqual(found(source.replace(KEYWORDS, (word) => word[0].toUpperCase() + word.slice(1))), expected);
      assert.deepEqual(found(source.replace(KEYWORDS, (word) => word.toUpperCase())), expected);
    });
  }
});

describe("updateDiagnostics — a template whose tags all follow a # or //", () => {
  it("is checked as a template: its text isn't code", () => {
    for (const source of [
      "See http://a.b/<% $x %>\n{ it's (text",
      "# Release <% if $x { %>\nNow (finally\n# <% } else { %>\nLater\n# <% } %>",
    ]) assert.deepEqual(diagnose(source), [], source);
    assert.deepEqual(diagnose("# Notes <% if $x %>").map((d) => d.code), [], "nothing but a comment");
    assert.ok(diagnose("Notes # <% if $x %>\ntext").some((d) => d.code === "template-missing-brace"));
  });
});

describe("updateDiagnostics — unused variables", () => {
  /**
   * Each unused-variable diagnostic in `source` as `line:start-end`.
   *
   * @param {string} source
   * @returns {string[]}
   */
  const where = (source) => only(source, "unused-variable").map((d) => `${d.range.start.line}:${d.range.start.character}-${d.range.end.character}`);

  it("hints at a variable the file assigns but never reads, shown faded", () => {
    const [d, ...rest] = only("set $count = 1;", "unused-variable");
    assert.equal(rest.length, 0);
    assert.equal(d.severity, DiagnosticSeverity.Hint);
    assert.deepEqual(d.tags, [DiagnosticTag.Unnecessary]);
    assert.equal(d.message, "'$count' is assigned but never read.");
    assert.deepEqual(where("set $count = 1;"), ["0:4-10"]);
  });

  it("marks every assignment of the variable, and an operation's output", () => {
    assert.deepEqual(where("set $x = 1;\nset local $x = 2;"), ["0:4-6", "1:10-12"]);
    assert.deepEqual(where("Get-Http(Url: u, ResponseBody => $body);"), ["0:33-38"]);
    assert.deepEqual(where("set @list = @(1, 2);\nset %map = %(a: 1);"), ["0:4-9", "1:4-8"]);
    assert.deepEqual(where("set ${my var} = 1;"), ["0:4-13"]);
    assert.equal(only("set ${my var} = 1;", "unused-variable")[0].message, "'${my var}' is assigned but never read.");
  });

  it("counts any read: in code, in a string, braced, in another casing", () => {
    for (const read of ["Log-Information $x;", 'Log-Information "value: $x";', "Log-Information ${x};", "Log-Information $X;", "if $x == 1 { }"]) {
      assert.deepEqual(where(`set $x = 1;\n${read}`), [], read);
    }
    assert.deepEqual(where("set $x = 1;\nset $x = $x + 1;"), [], "a read on the right-hand side");
  });

  it("tells variables of different sigils apart", () => {
    assert.deepEqual(where("set $x = 1;\nLog-Information @x;"), ["0:4-6"]);
  });

  it("reads in a text template's literal output count", () => {
    assert.deepEqual(where('<% set $name = "a"; %>\n{ "name": $ToJson($name) }'), []);
    assert.deepEqual(where('<% set $name = "a"; %>\n{ "name": "x" }'), ["0:7-12"]);
  });

  it("leaves out globals, module parameters, loop variables and documented names", () => {
    assert.deepEqual(where("global $g = 1;\nset global $h = 2;"), [], "other scripts can read a global");
    assert.deepEqual(where("module M<out $result> {\n  set $result = 1;\n}"), [], "the caller reads an output parameter");
    assert.deepEqual(where("module M<in $p> {\n}"), []);
    assert.deepEqual(where("foreach $item in @list { }"), []);
    assert.deepEqual(where("set $PackageName = 1;"), [], "a runtime variable the product reads");
    assert.deepEqual(where("set ${PackageName} = 1;"), [], "the same, braced");
  });

  it("checks nothing in a file that reads variables by name or runs code that can", () => {
    for (const reader of [
      '$GetVariableValue("x")',
      'Log-Information $IsVariableDefined("x");',
      'Log-Information $Eval("$x");',
      "Apply-Template(Asset: report, OutputVariable => $out);",
      "PSCall Script;",
      "InedoCore::PSCall Script;",
      "pscall Script;",
      'OSExec(Text: "Log-Information `$x;");',
      "Exec(FileName: a.exe, ImportVariables: true);",
    ]) {
      assert.deepEqual(where(`set $x = 1;\n${reader}`), [], reader);
    }
  });

  it("checks nothing in a file that calls a module declared elsewhere, which may read its variables", () => {
    assert.deepEqual(where("set $x = 1;\ncall Shared;"), []);
    assert.deepEqual(where("set $x = 1;\ncall MyRaft::Shared;\nmodule Shared {\n}"), [], "a raft's module");
    assert.deepEqual(where("set $x = 1;\ncall Local;\nmodule Local {\n}"), ["0:4-6"], "this file's module");
  });

  it("is a rule like the others: off removes it, a severity replaces Hint", () => {
    assert.deepEqual(only("set $x = 1;", "unused-variable", { diagnosticRules: { "unused-variable": "off" } }), []);
    const [d] = only("set $x = 1;", "unused-variable", { diagnosticRules: { "unused-variable": "warning" } });
    assert.equal(d.severity, DiagnosticSeverity.Warning);
    assert.deepEqual(d.tags, [DiagnosticTag.Unnecessary]);
  });

  it("checks a long file in time linear in its length", () => {
    // 20,000 variables, half of them unused: a check that looked each one up
    // in the whole text again would take minutes.
    const source = Array.from({ length: 20000 }, (_, i) => `set $v${i} = ${i};${i % 2 ? ` Log-Information $v${i};` : ""}`).join("\n");
    assert.equal(assertLinearTime(() => only(source, "unused-variable")).length, 10000);
  });
});

describe("updateDiagnostics — logging", () => {
  const channel = /** @type {any} */ (require("../vscode-stub").window.createOutputChannel());

  /**
   * A collection that keeps what was set, by URI.
   *
   * @returns {{ collection: any, sets: () => number, current: (uri: any) => any[] | undefined }}
   */
  function recordingCollection() {
    /** @type {Map<string, any[]>} */
    const byUri = new Map();
    let count = 0;
    return {
      collection: { set: (/** @type {any} */ uri, /** @type {any[]} */ issues) => { count++; byUri.set(uri.toString(), issues); } },
      sets: () => count,
      current: (uri) => byUri.get(uri.toString()),
    };
  }

  it("logs a check that throws, with the file, and keeps the file's last diagnostics", () => {
    const document = /** @type {any} */ (makeDocument("if x == 5 {\n}", { uri: "file:///broken.otter" }));
    const { collection, sets, current } = recordingCollection();
    updateDiagnostics(document, collection, ctx);
    const before = current(document.uri);
    assert.equal(before?.length, 1);

    channel.lines.length = 0;
    const failure = new Error("a check broke");
    document.getText = () => { throw failure; };
    assert.doesNotThrow(() => updateDiagnostics(document, collection, ctx));
    assert.equal(sets(), 1, "the collection is left as it was");
    assert.equal(current(document.uri), before);
    const errors = channel.lines.filter((/** @type {any[]} */ [level]) => level === "error");
    assert.equal(errors.length, 1);
    assert.match(errors[0][1], /broken\.otter/);
    assert.equal(errors[0][2], failure, "the error itself, so the log has its stack");
  });

  it("logs each run's file, problem count and time at debug level", () => {
    channel.lines.length = 0;
    updateDiagnostics(makeDocument("if x == 5 {\n}", { uri: "file:///timed.otter" }), recordingCollection().collection, ctx);
    const debug = channel.lines.filter((/** @type {any[]} */ [level]) => level === "debug").map((/** @type {any[]} */ [, message]) => message);
    assert.equal(debug.length, 1);
    assert.match(debug[0], /^Checked timed\.otter: 1 problem\(s\) in \d+ ms$/);
  });
});
