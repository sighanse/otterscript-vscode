// @ts-check
/**
 * @fileoverview Unit tests for the quick fixes of src/providers/code-actions.js:
 * each fix factory's edit, the closest-name suggestions and the
 * missing-argument fix; then, on the real checks' diagnostics, the
 * lightbulb provider, Fix All (the command and the source.fixAll action),
 * and the commands that turn a code off and re-check a file.
 *
 * Requires the vscode stub before code-actions.js (which pulls in vscode) loads.
 */

require("../vscode-stub");

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const { Position } = require("../vscode-stub");
const stub = require("../vscode-stub");
const { makeDocument } = require("./fake-document");
const { captureRegistrations, stubProperty, useWorkspace } = require("./fake-workspace");
const { updateDiagnostics } = require("../../src/diagnostics.js");
const {
  createAssignmentInConditionFix,
  createAwaitTokenFix,
  createDeclareModuleAction,
  createDirectiveValueFix,
  createForToForeachFix,
  createInvalidOperatorFix,
  createMissingArgumentFix,
  createMissingDollarFix,
  createTemplateEndFix,
  createUnknownArgumentFix,
  createUnknownDirectiveFix,
  createUnknownFunctionFix,
  createUnknownModuleFix,
  createUnknownNamespaceFix,
  createUnknownOperationFix,
  nearestNamespace,
  registerCodeActions,
} = require("../../src/providers/code-actions.js");

/**
 * A fake `vscode.TextDocument` backed by a plain string (see fake-document.js).
 *
 * @param {string} text
 * @returns {any}
 */
const makeDoc = (text) => makeDocument(text);

// ============================================================
// nearestNamespace
// ============================================================

describe("nearestNamespace", () => {
  it("returns the canonical casing for a case-only mismatch", () => {
    assert.equal(nearestNamespace("proget"), "ProGet");
    assert.equal(nearestNamespace("WINDOWS"), "Windows");
  });

  it("corrects a small typo (insertion, substitution, transposition)", () => {
    assert.equal(nearestNamespace("PowerShel"), "PowerShell");
    assert.equal(nearestNamespace("Windoze"), "Windows");
    assert.equal(nearestNamespace("Dokcer"), "Docker");
    assert.equal(nearestNamespace("filez"), "Files");
  });

  it("returns null for a token that is not a plausible typo of any namespace", () => {
    assert.equal(nearestNamespace("Frobnicate"), null);
    assert.equal(nearestNamespace("Xyzzy"), null);
  });
});

// ============================================================
// createUnknownNamespaceFix
// ============================================================

describe("createUnknownNamespaceFix", () => {
  /**
   * @param {string} line
   * @param {number} start
   * @param {number} end
   */
  const fixFor = (line, start, end) => {
    const doc = makeDoc(line);
    const diagnostic = /** @type {any} */ ({
      range: { start: new Position(0, start), end: new Position(0, end) },
      code: "unknown-namespace",
      source: "OtterScript",
    });
    return createUnknownNamespaceFix(doc, diagnostic);
  };

  it("replaces the token with the nearest known namespace", () => {
    const fix = /** @type {any} */ (fixFor("Windoze::Sign-Exe (SubjectName: x);", 0, 7));
    assert.ok(fix);
    assert.equal(fix.title, "Change namespace to 'Windows'");
    assert.equal(fix.isPreferred, false, "a guess: left to the lightbulb, not Fix All");
    const [op, , range, newText] = fix.edit.edits[0];
    assert.equal(op, "replace");
    assert.equal(newText, "Windows");
    assert.equal(range.start.character, 0);
    assert.equal(range.end.character, 7);
  });

  it("fixes a case-only mismatch to canonical casing", () => {
    const fix = fixFor("proget::Install-Package (Name: x);", 0, 6);
    assert.ok(fix);
    assert.equal(fix.title, "Change namespace to 'ProGet'");
    assert.equal(fix.isPreferred, true, "only the casing: Fix All applies it");
  });

  it("returns null when nothing is close enough to suggest", () => {
    assert.equal(fixFor("Frobnicate::Do-Thing x;", 0, 10), null);
  });
});

// ============================================================
// Name suggestions and missing arguments
// ============================================================

describe("name-suggestion and missing-argument fixes", () => {
  /**
   * The fix `factory` offers for a diagnostic over `[start, end)` of `text`'s
   * line `line`.
   *
   * @param {(doc: any, diagnostic: any) => any} factory
   * @param {string} text
   * @param {number} start
   * @param {number} end
   * @param {number} [line]
   * @returns {any}
   */
  const fixFor = (factory, text, start, end, line = 0) =>
    factory(makeDoc(text), { range: new stub.Range(new Position(line, start), new Position(line, end)), source: "OtterScript" });
  /**
   * `text` with the fix's edits applied.
   *
   * @param {any} fix
   * @param {string} text
   * @returns {string}
   */
  const applied = (fix, text) => {
    const doc = makeDoc(text);
    const edits = fix.edit.edits.map((/** @type {any} */ [op, , where, newText]) => {
      const start = doc.offsetAt(op === "insert" ? where : where.start);
      return { start, end: op === "insert" ? start : doc.offsetAt(where.end), newText };
    });
    return edits.sort((/** @type {any} */ a, /** @type {any} */ b) => b.start - a.start)
      .reduce((/** @type {string} */ out, /** @type {any} */ e) => out.slice(0, e.start) + e.newText + out.slice(e.end), text);
  };
  /**
   * @param {any} doc
   * @param {any} diagnostic
   */
  const anyProduct = (doc, diagnostic) => createUnknownFunctionFix(doc, diagnostic, "any");

  it("changes an unknown function to the closest of its sigil, preferred only for a casing difference", () => {
    const fix = fixFor(anyProduct, "set $s = $Substrng($x, 1);", 10, 18);
    assert.equal(fix.title, "Change to '$Substring'");
    assert.equal(fix.isPreferred, false);
    assert.equal(applied(fix, "set $s = $Substrng($x, 1);"), "set $s = $Substring($x, 1);");
    assert.equal(fixFor(anyProduct, "set $s = $substring($x, 1);", 10, 19).isPreferred, true);
    assert.equal(fixFor(anyProduct, "set @l = @Splitt($x);", 10, 16).title, "Change to '@Split'");
    assert.equal(fixFor(anyProduct, "set $s = $Frobnicate();", 10, 20), null);
  });

  it("changes an unknown operation to the closest one, in the namespace written", () => {
    /**
     * @param {any} doc
     * @param {any} diagnostic
     */
    const factory = (doc, diagnostic) => createUnknownOperationFix(doc, diagnostic, "any");
    assert.equal(fixFor(factory, "Copy-Fils(To: $x);", 0, 9).title, "Change to 'Copy-Files'");
    assert.equal(fixFor(factory, "ProGet::Create-Directori(Path: x);", 8, 24).title, "Change to 'Create-Directory'");
    assert.equal(fixFor(factory, "Frobnicate-Everything;", 0, 21), null);
  });

  it("changes a misspelt argument name to the documented one", () => {
    const text = 'Copy-Files(Fomr: "a", To: "b");';
    const fix = fixFor(createUnknownArgumentFix, text, 11, 15);
    assert.equal(fix.title, "Change to 'From'");
    assert.equal(applied(fix, text), 'Copy-Files(From: "a", To: "b");');
  });

  it("adds the missing required arguments after the last one, on lines of their own in a multi-line call", () => {
    /**
     * @param {string} text
     * @param {number} start - Of the operation name, on line 0
     * @param {number} end
     */
    const add = (text, start, end) => {
      const fix = fixFor(createMissingArgumentFix, text, start, end);
      assert.equal(fix.isPreferred, false, "the values are the user's to write");
      return applied(fix, text);
    };
    assert.equal(add('Copy-Files(From: "a, b");', 0, 10), 'Copy-Files(From: "a, b", To: );');
    assert.equal(add("Copy-Files();", 0, 10), "Copy-Files(To: );");
    assert.equal(add('Copy-Files(\n    From: "a" # (source)\n);', 0, 10), 'Copy-Files(\n    From: "a", # (source)\n    To: \n);');
    assert.equal(add('Copy-Files(\n    Include: @("*"),\n);', 0, 10), 'Copy-Files(\n    Include: @("*"),\n    To: \n);');
    assert.equal(add('Jira::Create-Issue(Title: "x");', 6, 18), 'Jira::Create-Issue(Title: "x", Type: );');
    // A block comment that goes on past the line: on the same line, not in the comment.
    assert.equal(add('Copy-Files(\n    From: "a" /* source\n    folder */\n);', 0, 10),
      'Copy-Files(\n    From: "a", To:  /* source\n    folder */\n);');
    assert.equal(fixFor(createMissingArgumentFix, 'Copy-Files(From: "a", To: "b");', 0, 10), null, "nothing missing any more");
  });
});

// ============================================================
// quick-fix factories
// ============================================================

describe("quick-fix factories", () => {
  /**
   * @param {number} s
   * @param {number} e
   */
  const diagAt = (s, e) => /** @type {any} */ ({
    range: { start: new Position(0, s), end: new Position(0, e) },
  });

  it("createMissingDollarFix inserts '$' at the diagnostic start", () => {
    const fix = /** @type {any} */ (createMissingDollarFix(makeDoc("if x == 5"), diagAt(3, 4)));
    assert.equal(fix.title, "Insert missing '$'");
    assert.equal(fix.isPreferred, true);
    assert.equal(fix.diagnostics.length, 1);
    const [op, , at, text] = fix.edit.edits[0];
    assert.equal(op, "insert");
    assert.equal(text, "$");
    assert.equal(at.character, 3);
  });

  it("createInvalidOperatorFix: & -> &&, | -> ||, other -> null", () => {
    const amp = /** @type {any} */ (createInvalidOperatorFix(makeDoc("if $a & $b"), diagAt(6, 7)));
    assert.equal(amp.title, "Replace '&' with '&&'");
    assert.equal(amp.edit.edits[0][3], "&&");
    const pipe = /** @type {any} */ (createInvalidOperatorFix(makeDoc("if $a | $b"), diagAt(6, 7)));
    assert.equal(pipe.edit.edits[0][3], "||");
    assert.equal(createInvalidOperatorFix(makeDoc("if $a + $b"), diagAt(6, 7)), null);
  });

  it("createAssignmentInConditionFix: '=' -> '==', anything else -> null", () => {
    const fix = /** @type {any} */ (createAssignmentInConditionFix(makeDoc("if $x = 5"), diagAt(6, 7)));
    assert.equal(fix.title, "Replace '=' with '=='");
    assert.equal(fix.edit.edits[0][3], "==");
    assert.equal(createAssignmentInConditionFix(makeDoc("if $x == 5"), diagAt(6, 8)), null);
  });

  it("createForToForeachFix replaces 'for' with 'foreach'", () => {
    const fix = /** @type {any} */ (createForToForeachFix(makeDoc("for $x in y"), diagAt(0, 3)));
    assert.equal(fix.title, "Replace 'for' with 'foreach'");
    assert.equal(fix.edit.edits[0][3], "foreach");
  });

  it("createForToForeachFix also works for a dashed loop variable", () => {
    assert.ok(createForToForeachFix(makeDoc("for $item-name in @list {"), diagAt(0, 3)));
  });

  it("createForToForeachFix offers nothing for the counting form, which has no foreach equivalent", () => {
    assert.equal(createForToForeachFix(makeDoc("for $i = 1 to 10 {"), diagAt(0, 3)), null);
  });

  it("createTemplateEndFix replaces the diagnostic range with '}'", () => {
    const fix = /** @type {any} */ (createTemplateEndFix(makeDoc("<% end %>"), diagAt(3, 6)));
    assert.equal(fix.title, "Replace with '}'");
    assert.equal(fix.edit.edits[0][0], "replace");
    assert.equal(fix.edit.edits[0][3], "}");
  });
});

// ============================================================
// The providers and commands
// ============================================================

/**
 * Registers the quick fixes with a diagnostics collection the real checks
 * fill, as extension.js does, or else `check`.
 *
 * @param {(document: any) => any[]} [check] - The diagnostics to report
 *   instead of the real checks'
 *
 * @returns {{
 *   quickFixes: any,
 *   fixAll: any,
 *   commands: Record<string, (...args: any[]) => any>,
 *   collection: Map<string, any[]>,
 *   checked: () => number
 * }} The lightbulb provider, the source.fixAll provider, the commands,
 *   the diagnostics by URI, and how many times a document was checked
 */
function registerFixes(check) {
  /** @type {Map<string, any[]>} */
  const collection = new Map();
  const diagnostics = {
    set: (/** @type {any} */ uri, /** @type {any[]} */ issues) => collection.set(uri.toString(), issues),
    get: (/** @type {any} */ uri) => collection.get(uri.toString()),
  };
  let runs = 0;
  /** @param {any} document */
  const runDiagnostics = (document) => {
    runs++;
    if (check) diagnostics.set(document.uri, check(document));
    else updateDiagnostics(document, /** @type {any} */ (diagnostics), /** @type {any} */ ({}));
  };
  const { providers, commands } = captureRegistrations(() => {
    registerCodeActions(/** @type {any} */ ({ product: "any", adaptiveCardMaxVersion: "1.6" }), /** @type {any} */ (diagnostics), runDiagnostics);
  });
  const [quickFixes, fixAll] = providers.CodeActionsProvider;
  return { quickFixes, fixAll, commands, collection, checked: () => runs };
}

/**
 * `document`'s diagnostics, from the real checks.
 *
 * @param {any} document
 * @returns {any[]}
 */
function diagnose(document) {
  /** @type {any[]} */
  let found = [];
  updateDiagnostics(document, /** @type {any} */ ({ set: (/** @type {any} */ _uri, /** @type {any[]} */ issues) => { found = issues; } }), /** @type {any} */ ({}));
  return found;
}

/**
 * Each edit of `edit` as `"<line>:<start>-<end> <text>"`, in order.
 *
 * @param {any} edit - A stub WorkspaceEdit
 * @returns {string[]}
 */
const describeEdits = (edit) => edit.edits.map((/** @type {any} */ [op, , where, text]) => {
  const range = op === "insert" ? { start: where, end: where } : where;
  return `${range.start.line}:${range.start.character}-${range.end.character} ${text}`;
});

/** Where the cursor is when only the diagnostics matter. */
const DOC_START = new stub.Range(0, 0, 0, 0);

describe("quick fixes (lightbulb)", () => {
  it("offers each diagnostic's fix, which re-checks the file once applied", () => {
    const { quickFixes } = registerFixes();
    const doc = makeDoc("if x == 5 {\n}\nif $a & $b {\n}");
    const actions = quickFixes.provideCodeActions(doc, DOC_START, { diagnostics: diagnose(doc) });
    const fixes = actions.filter((/** @type {any} */ a) => a.edit);
    assert.deepEqual(fixes.map((/** @type {any} */ a) => a.title), ["Insert missing '$'", "Replace '&' with '&&'"]);
    assert.deepEqual(fixes[0].command, { command: "otterscript.refreshDiagnostics", title: "Refresh OtterScript diagnostics", arguments: [doc.uri] });
  });

  it("offers to turn off each code once, after the fixes, in the workspace's settings when a folder is open", (t) => {
    const { quickFixes } = registerFixes();
    const doc = makeDoc("if x == 5 {\n}\nif y == 6 {\n}\nLog-Informaton hi;");
    const diagnostics = diagnose(doc);
    const titles = () => quickFixes.provideCodeActions(doc, DOC_START, { diagnostics }).map((/** @type {any} */ a) => a.title);
    assert.deepEqual(titles(), [
      "Insert missing '$'",
      "Insert missing '$'",
      "Change to 'Log-Information'",
      "Turn off 'missing-dollar' diagnostics in user settings",
      "Turn off 'unknown-operation' diagnostics in user settings",
    ]);
    stubProperty(t, stub.workspace, "workspaceFolders", [{}]);
    assert.equal(titles().at(-1), "Turn off 'unknown-operation' diagnostics in workspace settings");
    const [turnOff] = quickFixes.provideCodeActions(doc, DOC_START, { diagnostics }).filter((/** @type {any} */ a) => !a.edit);
    assert.deepEqual(turnOff.command.arguments, ["missing-dollar"]);
    assert.deepEqual(turnOff.diagnostics, [diagnostics[0]]);
  });

  it("offers the fixes that need a setting: a map function's name and an Adaptive Card's version", () => {
    const { quickFixes } = registerFixes();
    const fixTitles = (/** @type {string} */ text) => {
      const doc = makeDoc(text);
      return quickFixes.provideCodeActions(doc, DOC_START, { diagnostics: diagnose(doc) })
        .filter((/** @type {any} */ a) => a.edit).map((/** @type {any} */ a) => a.title);
    };
    assert.deepEqual(fixTitles("set %m = %MapAd(%m, k, v);"), ["Change to '%MapAdd'"]);
    assert.deepEqual(
      fixTitles('<% set $x = 1; %>{ "type": "AdaptiveCard", "version": "1.2", "body": [ { "type": "Table", "rows": [] } ] }'),
      ["Change card version to 1.5"]
    );
  });

  it("fixes a template's JSON: a comma too many or missing, a property name or backslash to quote", () => {
    const { quickFixes } = registerFixes();
    /**
     * The JSON fix offered for `body` in a template, and its edits.
     *
     * @param {string} body
     * @returns {{ title: string, preferred: boolean, edits: string[] }[]}
     */
    const jsonFixes = (body) => {
      const doc = makeDoc(`<% set $x = 1; %>\n${body}`);
      const diagnostics = diagnose(doc).filter((d) => d.code.value === "template-json-syntax");
      return quickFixes.provideCodeActions(doc, DOC_START, { diagnostics })
        .filter((/** @type {any} */ a) => a.edit)
        .map((/** @type {any} */ a) => ({ title: a.title, preferred: a.isPreferred, edits: describeEdits(a.edit) }));
    };
    assert.deepEqual(jsonFixes('{ "a": 1, }'), [{ title: "Remove the comma", preferred: true, edits: ["1:8-9 "] }]);
    assert.deepEqual(jsonFixes('{ "a": 1 "b": 2 }'), [{ title: "Add ','", preferred: true, edits: ["1:8-8 ,"] }]);
    assert.deepEqual(jsonFixes("{ name: 1 }"), [{ title: "Quote 'name'", preferred: true, edits: ['1:2-6 "name"'] }]);
    assert.deepEqual(jsonFixes('{ "p": "C:\\Program Files" }'), [{ title: "Escape the backslash", preferred: true, edits: ["1:10-11 \\\\"] }]);
    assert.deepEqual(jsonFixes('{ "a": yes }'), [], "no fix for a guess");
  });

  it("offers no JSON fix once the text has changed under the diagnostic", () => {
    const { quickFixes } = registerFixes();
    const before = makeDoc('<% set $x = 1; %>\n{ "a": 1, }');
    const [diagnostic] = diagnose(before).filter((d) => d.code.value === "template-json-syntax");
    const after = makeDoc('<% set $x = 1; %>\n{ "a": 1 }');
    const actions = quickFixes.provideCodeActions(after, DOC_START, { diagnostics: [diagnostic] });
    assert.deepEqual(actions.filter((/** @type {any} */ a) => a.edit), []);
  });

  it("ignores other extensions' diagnostics and codes it has no fix or rule for", () => {
    const { quickFixes } = registerFixes();
    const doc = makeDoc("if x == 5 {\n}");
    const [diagnostic] = diagnose(doc);
    const range = diagnostic.range;
    const diagnostics = [
      Object.assign(new stub.Diagnostic(range, "spelling"), { source: "cSpell", code: "missing-dollar" }),
      Object.assign(new stub.Diagnostic(range, "other"), { source: "OtterScript", code: "no-such-code" }),
      // A fix that doesn't apply (the text isn't '&' or '|'): only the "Turn off".
      Object.assign(new stub.Diagnostic(range, "operator"), { source: "OtterScript", code: "invalid-operator" }),
    ];
    assert.deepEqual(
      quickFixes.provideCodeActions(doc, DOC_START, { diagnostics }).map((/** @type {any} */ a) => a.title),
      ["Turn off 'invalid-operator' diagnostics in user settings"]
    );
  });
});

describe("Fix All", () => {
  /**
   * Runs the Fix All command on `document` as the active editor.
   *
   * @param {import("node:test").TestContext} t - The test, which the editor
   *   and the stubbed VS Code calls last for
   * @param {any} document
   * @returns {Promise<{ messages: string[], applied: any[], checked: number }>}
   *   What it said, the edits it applied, and how many times it checked the file
   */
  async function runFixAll(t, document) {
    const { commands, checked } = registerFixes();
    /** @type {string[]} */
    const messages = [];
    /** @type {any[]} */
    const applied = [];
    stubProperty(t, stub.window, "activeTextEditor", { document });
    stubProperty(t, stub.window, "showInformationMessage", (/** @type {string} */ message) => messages.push(message));
    stubProperty(t, stub.workspace, "applyEdit", async (/** @type {any} */ edit) => applied.push(edit));
    await commands["otterscript.fixAll"]();
    return { messages, applied, checked: checked() };
  }

  it("applies every preferred fix as one edit, from the end of the file, and re-checks", async (t) => {
    const doc = makeDoc("if x == 5 {\n}\nif $a & $b {\n}\nLog-Informaton hi;");
    const { messages, applied, checked } = await runFixAll(t, doc);
    assert.equal(applied.length, 1);
    // The operation name is a guess, left to the lightbulb.
    assert.deepEqual(describeEdits(applied[0]), ["2:6-7 &&", "0:3-3 $"]);
    assert.deepEqual(messages, [`Fixed 2 issue(s) in ${doc.fileName}`]);
    assert.equal(checked, 2, "before, for fresh ranges, and after");
  });

  it("applies an edit two diagnostics share once, and skips a fix that doesn't apply", () => {
    const doc = makeDoc("if x == 5 {\n}");
    const [missing] = diagnose(doc);
    const operator = Object.assign(new stub.Diagnostic(missing.range, "operator"), { source: "OtterScript", code: "invalid-operator" });
    const { fixAll } = registerFixes(() => [missing, missing, operator]);
    const [action] = fixAll.provideCodeActions(doc, undefined, { diagnostics: [], only: stub.CodeActionKind.SourceFixAll });
    assert.deepEqual(describeEdits(action.edit), ["0:3-3 $"]);
  });

  it("says when nothing is fixable, or nothing can be fixed without a guess", async (t) => {
    const clean = makeDoc("Log-Information hi;");
    assert.deepEqual((await runFixAll(t, clean)).messages, [`No fixable OtterScript issues found in ${clean.fileName}`]);
    const guess = makeDoc("Log-Informaton hi;");
    const { messages, applied } = await runFixAll(t, guess);
    assert.deepEqual(messages, [`No issues in ${guess.fileName} can be fixed automatically; see the lightbulb for the remaining fixes`]);
    assert.deepEqual(applied, []);
  });

  it("does nothing without an OtterScript editor", async (t) => {
    const { commands, checked } = registerFixes();
    await commands["otterscript.fixAll"]();
    stubProperty(t, stub.window, "activeTextEditor", { document: makeDocument("if x == 5 {\n}", { languageId: "plaintext" }) });
    await commands["otterscript.fixAll"]();
    assert.equal(checked(), 0);
  });

  it("is offered as the source.fixAll action only when that kind is asked for", () => {
    const { fixAll } = registerFixes();
    const doc = makeDoc("if x == 5 {\n}");
    assert.deepEqual(fixAll.provideCodeActions(doc, undefined, { diagnostics: [] }), []);
    assert.deepEqual(fixAll.provideCodeActions(doc, undefined, { diagnostics: [], only: stub.CodeActionKind.QuickFix }), []);
    const [action] = fixAll.provideCodeActions(doc, undefined, { diagnostics: [], only: stub.CodeActionKind.SourceFixAll });
    assert.equal(action.kind.value, "source.fixAll.otterscript");
    assert.deepEqual(describeEdits(action.edit), ["0:3-3 $"]);
    assert.deepEqual(fixAll.provideCodeActions(makeDoc("Log-Informaton hi;"), undefined, { diagnostics: [], only: stub.CodeActionKind.SourceFixAll }), []);
  });
});

describe("turning a diagnostic off", () => {
  /**
   * Runs the command behind "Turn off '<code>'" with the rules already set at
   * the user and workspace levels.
   *
   * @param {import("node:test").TestContext} t - The test, which the
   *   stubbed settings last for
   * @param {unknown} code
   * @param {{ folderOpen?: boolean }} [options]
   * @returns {Promise<any[]>} The settings updates it made: `[key, value, target]`
   */
  async function turnOff(t, code, { folderOpen = false } = {}) {
    const { commands } = registerFixes();
    /** @type {any[]} */
    const updates = [];
    stubProperty(t, stub.workspace, "getConfiguration", () => ({
      inspect: () => ({ globalValue: { "unknown-operation": "warning" }, workspaceValue: { "missing-dollar": "error" } }),
      update: async (/** @type {any[]} */ ...args) => updates.push(args),
    }));
    stubProperty(t, stub.workspace, "workspaceFolders", folderOpen ? [{}] : undefined);
    await commands["otterscript.disableDiagnosticRule"](code);
    return updates;
  }

  it("adds the code as off to the user's rules, keeping the others", async (t) => {
    assert.deepEqual(await turnOff(t, "invalid-operator"), [
      ["diagnostics.rules", { "unknown-operation": "warning", "invalid-operator": "off" }, stub.ConfigurationTarget.Global],
    ]);
  });

  it("writes to the workspace's rules when a folder is open", async (t) => {
    assert.deepEqual(await turnOff(t, "invalid-operator", { folderOpen: true }), [
      ["diagnostics.rules", { "missing-dollar": "error", "invalid-operator": "off" }, stub.ConfigurationTarget.Workspace],
    ]);
  });

  it("ignores anything but a known code", async (t) => {
    assert.deepEqual(await turnOff(t, "no-such-code"), []);
    assert.deepEqual(await turnOff(t, undefined), []);
  });
});

describe("refreshing diagnostics", () => {
  it("re-checks an open OtterScript document, and nothing else", () => {
    const { commands, checked } = registerFixes();
    const doc = makeDoc("if x == 5 {\n}");
    const text = makeDocument("x", { languageId: "plaintext" });
    const disk = useWorkspace({ open: [doc, text] });
    try {
      const refresh = commands["otterscript.refreshDiagnostics"];
      refresh(doc.uri);
      assert.equal(checked(), 1);
      refresh(text.uri);
      refresh(stub.Uri.parse("file:///closed.otter"));
      refresh(undefined);
      assert.equal(checked(), 1);
    } finally {
      disk.restore();
    }
  });
});

describe("createDeclareModuleAction", () => {
  /**
   * `source` (with the cursor at its `|`) after the action, or null when it
   * isn't offered.
   *
   * @param {string} source
   * @param {any[] | null} [modules] - The workspace's
   * @returns {string | null}
   */
  const created = (source, modules = []) => {
    const offset = source.indexOf("|");
    const text = source.replaceAll("|", "");
    const document = makeDocument(text);
    if (text.includes("\r\n")) Object.assign(document, { eol: stub.EndOfLine.CRLF });
    const action = createDeclareModuleAction(document, document.positionAt(offset), () => modules);
    if (!action) return null;
    assert.equal(action.isPreferred, false);
    const [[op, , { start }, snippet]] = /** @type {any} */ (action.edit).edits;
    assert.equal(op, "snippet");
    assert.match(snippet, /\{\r?\n\t\$0\r?\n\}/, "the cursor goes in the module's body");
    // What it inserts: without the cursor's line, and with the escaped characters.
    const inserted = snippet.replace(/\t\$0\r?\n/, "").replace(/\\([\\$}])/g, "$1");
    assert.doesNotMatch(snippet.replace(/\\[\\$}]/g, "").replace("$0", ""), /\$/, "a '$' that isn't escaped is a snippet variable");
    const at = document.offsetAt(start);
    return text.slice(0, at) + inserted + text.slice(at);
  };
  /** @param {string} call - With its cursor; returns the module's first line */
  const header = (call) => created(call)?.split("\n")[0];

  it("declares the module above the call", () => {
    assert.equal(created("call Dep|loy;"), "module Deploy\n{\n}\n\ncall Deploy;");
    assert.equal(created("call Deploy|\r\n(\r\n);\r\n"), "module Deploy\r\n{\r\n}\r\n\r\ncall Deploy\r\n(\r\n);\r\n");
  });

  it("makes the arguments parameters", () => {
    assert.equal(header('call |A(Server: "a, b", Tags: @(1, 2), Map: %(a: 1), Result => $r, All => @list);'),
      "module A<$Server, @Tags, %Map, out $Result, out @All>");
    assert.equal(header('call |A($path, "x", @list, $f(1), $PATH, Path: 1);'), "module A<$Argument1, $Argument2, @list, $Argument4, $Argument5, $Path>");
    assert.equal(header("call |A(X: 1, /* none */);"), "module A<$X>");
    assert.equal(header("call |A();"), "module A");
  });

  it("makes a parameter of each positional argument, also of a variable passed twice", () => {
    assert.equal(header('call |A($a, $a, "x");'), "module A<$a, $Argument2, $Argument3>");
    assert.equal(header("call |A(1, Argument1: 2, 3);"), "module A<$Argument2, $Argument1, $Argument3>");
  });

  it("isn't offered in a template that isn't recognized as one", () => {
    assert.equal(created("# <% $x %>\ncall B|;"), null);
  });

  it("makes a module the call has no problem with", () => {
    const result = created("call |A(Server: a, @(1), Result => $r);\nLog-Information $r;");
    assert.deepEqual(diagnose(makeDocument(/** @type {string} */ (result))).map((d) => d.message), []);
  });

  it("goes above the top-level statement the call is in, and its comment", () => {
    const start = "Log-Information a;\n\n";
    const rest = "# Why\nif $x == 1\n{\n    Foo;\n}\nelse\n{\n    call B|;\n}\n";
    assert.equal(created(start + rest), `${start}module B\n{\n}\n\n${rest.replaceAll("|", "")}`);
    assert.equal(created("module A\n{\n    call B|;\n}\n"), "module B\n{\n}\n\nmodule A\n{\n    call B;\n}\n");
    assert.equal(created("set $a = @(1,\n    2);\nset $b\n    = 1; call B|;"), "set $a = @(1,\n    2);\nmodule B\n{\n}\n\nset $b\n    = 1; call B;".replace("2);\nmodule", "2);\n\nmodule"));
  });

  it("keeps the script's first comment first, and apart from the module", () => {
    assert.equal(created("##AH:UseTextMode\ncall B|;"), "##AH:UseTextMode\n\nmodule B\n{\n}\n\ncall B;");
    assert.equal(created("Foo;\n#endregion\ncall B|;"), "Foo;\n#endregion\n\nmodule B\n{\n}\n\ncall B;");
  });

  it("isn't offered for a module that exists or may exist, or where there's no finished call", () => {
    const elsewhere = { name: "deploy", params: [], uri: { toString: () => "file:///lib.otter" }, range: null };
    assert.equal(created("call Deploy|;", [elsewhere]), null, "in another file");
    assert.equal(created("call Deploy|;", null), null, "not indexed yet");
    for (const source of [
      "module B\n{\n}\ncall b|;",
      "module B|\n{\n}",
      "call Raft::B|;",
      "call B|",
      "call B|(X: 1",
      "Log-Information please call B|;",
      "# call B|;",
      "call B; F|oo;",
      "<% call B|; %>",
    ]) assert.equal(created(source), null, source);
  });

  it("is in the lightbulb, but not in Fix All", () => {
    const { quickFixes, fixAll } = registerFixes();
    const doc = makeDoc("call Deploy;");
    const [action] = quickFixes.provideCodeActions(doc, new stub.Range(0, 6, 0, 6), { diagnostics: [] });
    assert.equal(action.title, "Create module 'Deploy'");
    assert.equal(action.command.command, "otterscript.refreshDiagnostics");
    assert.deepEqual(fixAll.provideCodeActions(doc, undefined, { diagnostics: [], only: stub.CodeActionKind.SourceFixAll }), []);
  });
});

describe("quick fixes for module calls", () => {
  const DEPLOY = "module Deploy<$Server, $Port, $Mode = 1>\n{\n}\n";
  /**
   * The text after the first fix for the first diagnostic with `code`, or null.
   *
   * @param {(document: any, diagnostic: any, modules?: any[]) => any} factory
   * @param {string} code
   * @param {string} source
   * @returns {string | null}
   */
  const fixed = (factory, code, source) => {
    const document = makeDocument(source);
    const diagnostic = diagnose(document).find((d) => d.code.value === code);
    assert.ok(diagnostic, `no ${code}`);
    const fix = factory(document, diagnostic);
    if (!fix) return null;
    assert.equal(fix.isPreferred, false, "a guess, or values to fill in");
    let text = source;
    for (const [op, , where, newText] of [...fix.edit.edits].reverse()) {
      const range = op === "insert" ? { start: where, end: where } : where;
      text = text.slice(0, document.offsetAt(range.start)) + newText + text.slice(document.offsetAt(range.end));
    }
    return text.slice(DEPLOY.length);
  };

  it("corrects a module's name and an argument's", () => {
    assert.equal(fixed(createUnknownModuleFix, "unknown-module", `${DEPLOY}call Deplyo(Server: a, Port: 1);`), "call Deploy(Server: a, Port: 1);");
    assert.equal(fixed(createUnknownArgumentFix, "unknown-argument", `${DEPLOY}call Deploy(Sever: a, Port: 1);`), "call Deploy(Server: a, Port: 1);");
    assert.equal(fixed(createUnknownArgumentFix, "unknown-argument", `${DEPLOY}call Deploy(Server: a, Port: 1, Colour: 2);`), null);
  });

  it("corrects an argument of a module with an underscore in its name", () => {
    const module = DEPLOY.replace("Deploy", "Dep_oy");
    assert.equal(fixed(createUnknownArgumentFix, "unknown-argument", `${module}call Dep_oy(Sever: a, Port: 1);`), "call Dep_oy(Server: a, Port: 1);");
  });

  it("adds the missing arguments, with parentheses when the call has none", () => {
    assert.equal(fixed(createMissingArgumentFix, "missing-required-argument", `${DEPLOY}call Deploy;`), "call Deploy(Server: , Port: );");
    assert.equal(fixed(createMissingArgumentFix, "missing-required-argument", `${DEPLOY}call Deploy();`), "call Deploy(Server: , Port: );");
    assert.equal(fixed(createMissingArgumentFix, "missing-required-argument", `${DEPLOY}call Deploy\n(\n    Server: a\n);`), "call Deploy\n(\n    Server: a,\n    Port: \n);");
  });
});

describe("with directive and await fixes", () => {
  /**
   * The fix offered for the first diagnostic of `code` in `text`, by the
   * real checks, and the line it leaves.
   *
   * @param {(doc: any, diagnostic: any) => any} factory
   * @param {string} text
   * @param {string} code
   * @returns {{ fix: any, line: string }}
   */
  function fixFirst(factory, text, code) {
    const doc = makeDoc(text);
    const diagnostic = diagnose(doc).find((d) => d.code.value === code);
    assert.ok(diagnostic, `a ${code} diagnostic`);
    const fix = factory(doc, diagnostic);
    if (!fix) return { fix, line: "" };
    const [, , range, newText] = fix.edit.edits[0];
    const lineText = doc.lineAt(range.start.line).text;
    return { fix, line: lineText.slice(0, range.start.character) + newText + lineText.slice(range.end.character) };
  }

  it("changes an unknown directive to the closest one, as a guess Fix All leaves alone", () => {
    const { fix, line } = fixFirst(createUnknownDirectiveFix, "with retyr=3, timeout=5 {\n}", "unknown-with-directive");
    assert.equal(fix.title, "Change to 'retry'");
    assert.equal(fix.isPreferred, false);
    assert.equal(line, "with retry=3, timeout=5 {");
    assert.equal(fixFirst(createUnknownDirectiveFix, "with frobnicate {\n}", "unknown-with-directive").fix, null);
  });

  it("changes an executionPolicy value to the closest allowed one, and fixes no other value", () => {
    const { fix, line } = fixFirst(createDirectiveValueFix, "with executionPolicy=onchnage {\n}", "invalid-with-directive-value");
    assert.equal(fix.title, "Change to 'onChange'");
    assert.equal(line, "with executionPolicy=onChange {");
    assert.equal(fixFirst(createDirectiveValueFix, "with retry=many {\n}", "invalid-with-directive-value").fix, null);
    assert.equal(fixFirst(createDirectiveValueFix, "with retry {\n}", "invalid-with-directive-value").fix, null);
    assert.equal(fixFirst(createDirectiveValueFix, "with executionPolicy=sometimes {\n}", "invalid-with-directive-value").fix, null, "nothing close");
  });

  it("changes an await's token to the closest one an async block in the file starts", () => {
    const { fix, line } = fixFirst(createAwaitTokenFix, "with async=build {\n}\nwith async=deploy {\n}\nawait biuld;", "unknown-await-token");
    assert.equal(fix.title, "Change to 'build'");
    assert.equal(line, "await build;");
    assert.equal(fixFirst(createAwaitTokenFix, "await build;", "unknown-await-token").fix, null, "no async block at all");
  });

  it("offers each fix in the lightbulb, and Fix All applies none of them", async () => {
    const doc = makeDoc("with retyr=3, executionPolicy=onchnage {\n}\nwith async=build {\n}\nawait biuld;");
    const { quickFixes, fixAll } = registerFixes();
    const titles = quickFixes.provideCodeActions(doc, DOC_START, { diagnostics: diagnose(doc) }).map((/** @type {any} */ a) => a.title);
    assert.deepEqual(titles.filter((/** @type {string} */ t) => t.startsWith("Change")), ["Change to 'retry'", "Change to 'onChange'", "Change to 'build'"]);
    assert.deepEqual(fixAll.provideCodeActions(doc, undefined, { diagnostics: [], only: stub.CodeActionKind.SourceFixAll }), []);
  });
});
