// @ts-check
/**
 * @fileoverview Integration tests for the diagnostics pipeline as VS Code runs
 * it: diagnostics published for opened files, the otterscript.diagnostics.rules
 * setting, quick fixes, and the Fix All command.
 */

const assert = require("node:assert/strict");
const path = require("node:path");
const vscode = require("vscode");
const {
  SAMPLES_DIR,
  closeAllEditors,
  codeOf,
  openContent,
  openFile,
  otterDiagnostics,
  positionOf,
  waitFor,
} = require("./helpers");

/**
 * Re-runs diagnostics for a document right away (skipping the typing
 * debounce) and returns the OtterScript ones. The refresh command awaits the
 * scan, so the result is final when it returns.
 *
 * @param {vscode.TextDocument} document
 * @returns {Promise<vscode.Diagnostic[]>}
 */
async function refreshDiagnostics(document) {
  await vscode.commands.executeCommand("otterscript.refreshDiagnostics", document.uri);
  return otterDiagnostics(document);
}

/**
 * Sets `otterscript.diagnostics.rules` in the test workspace's settings;
 * `undefined` removes it.
 *
 * @param {Record<string, string> | undefined} rules
 * @returns {Promise<void>}
 */
async function setRules(rules) {
  await vscode.workspace
    .getConfiguration("otterscript")
    .update("diagnostics.rules", rules, vscode.ConfigurationTarget.Workspace);
}

/**
 * The quick fixes offered for a diagnostic.
 *
 * @param {vscode.TextDocument} document
 * @param {vscode.Diagnostic} diagnostic
 * @returns {Thenable<vscode.CodeAction[]>}
 */
function quickFixes(document, diagnostic) {
  return vscode.commands.executeCommand(
    "vscode.executeCodeActionProvider", document.uri, diagnostic.range, vscode.CodeActionKind.QuickFix.value
  );
}

describe("diagnostics", () => {
  afterEach(closeAllEditors);

  it("publishes the documented number of diagnostics for the sample files", async () => {
    // Same counts as test/unit/fixtures.test.js, but through VS Code itself.
    for (const [file, expected] of [
      ["sample.otter", 22],
      ["sample-valid.otter", 0],
      ["sample-docs.otter", 0],
      ["sample-docs-template.otter", 0],
      ["sample-template.otter", 13],
      ["sample-template-valid.otter", 0],
      ["sample-card-version.otter", 5],
    ]) {
      const document = await openFile(path.join(SAMPLES_DIR, /** @type {string} */ (file)));
      assert.equal((await refreshDiagnostics(document)).length, expected, /** @type {string} */ (file));
    }
  });

  it("shows a variable the file never reads faded, as a hint", async () => {
    const document = await openContent("set $unused = 1;\n");
    const [diagnostic, ...rest] = await refreshDiagnostics(document);
    assert.equal(rest.length, 0);
    assert.equal(codeOf(diagnostic), "unused-variable");
    assert.equal(diagnostic.severity, vscode.DiagnosticSeverity.Hint);
    assert.deepEqual(diagnostic.tags, [vscode.DiagnosticTag.Unnecessary]);
  });

  it("updates diagnostics after an edit", async () => {
    const document = await openContent("Log-Information \"ok\";\n");
    assert.equal((await refreshDiagnostics(document)).length, 0);

    const editor = /** @type {vscode.TextEditor} */ (vscode.window.activeTextEditor);
    await editor.edit((edit) => edit.insert(new vscode.Position(1, 0), "Log-InformatZZion \"x\";\n"));

    const [diagnostic] = await waitFor(
      () => {
        const found = otterDiagnostics(document);
        return found.length > 0 && found;
      },
      "the unknown-operation diagnostic after the edit"
    );
    assert.equal(codeOf(diagnostic), "unknown-operation");
  });

  it("checks a with block's directives and an await's token", async () => {
    const document = await openContent("with retyr=3, executionPolicy=sometimes {\n}\nawait build;\n");
    const codes = (await refreshDiagnostics(document)).map(codeOf).sort();
    assert.deepEqual(codes, ["invalid-with-directive-value", "unknown-await-token", "unknown-with-directive"]);
  });
});

describe("otterscript.diagnostics.rules", () => {
  afterEach(async () => {
    await setRules(undefined);
    await closeAllEditors();
  });

  const source = "Log-InformatZZion \"x\";\nif count == 1 {\n}\n";

  it("hides a diagnostic set to off and restores it when the rule is removed", async () => {
    const document = await openContent(source);
    assert.deepEqual((await refreshDiagnostics(document)).map(codeOf).sort(), ["missing-dollar", "unknown-operation"]);

    await setRules({ "unknown-operation": "off" });
    await waitFor(
      () => otterDiagnostics(document).map(codeOf).join() === "missing-dollar",
      "unknown-operation to disappear"
    );

    await setRules(undefined);
    await waitFor(() => otterDiagnostics(document).length === 2, "unknown-operation to come back");
  });

  it("changes the severity of a diagnostic", async () => {
    const document = await openContent(source);
    await setRules({ "missing-dollar": "hint" });
    const diagnostic = await waitFor(
      () => otterDiagnostics(document).find((d) => codeOf(d) === "missing-dollar" && d.severity === vscode.DiagnosticSeverity.Hint),
      "missing-dollar to become a hint"
    );
    assert.ok(diagnostic);
  });

  it("the 'Turn off' quick fix writes the rule to workspace settings", async () => {
    const document = await openContent(source);
    const diagnostic = (await refreshDiagnostics(document)).find((d) => codeOf(d) === "unknown-operation");
    assert.ok(diagnostic);

    const turnOff = (await quickFixes(document, diagnostic)).find((a) => a.title.startsWith("Turn off 'unknown-operation'"));
    assert.ok(turnOff?.command, "the quick fix is offered");
    await vscode.commands.executeCommand(turnOff.command.command, ...(turnOff.command.arguments ?? []));

    const inspected = vscode.workspace.getConfiguration("otterscript").inspect("diagnostics.rules");
    assert.deepEqual(inspected?.workspaceValue, { "unknown-operation": "off" });
    await waitFor(() => !otterDiagnostics(document).some((d) => codeOf(d) === "unknown-operation"), "the diagnostic to disappear");
  });
});

describe("quick fixes", () => {
  afterEach(closeAllEditors);

  it("offers and applies the missing-$ fix", async () => {
    const document = await openContent("if count == 1 {\n}\n");
    const [diagnostic] = await refreshDiagnostics(document);
    assert.equal(codeOf(diagnostic), "missing-dollar");

    const fix = (await quickFixes(document, diagnostic)).find((a) => a.title === "Insert missing '$'");
    assert.ok(fix?.edit, "the fix is offered");
    await vscode.workspace.applyEdit(fix.edit);
    assert.equal(document.lineAt(0).text, "if $count == 1 {");
  });

  it("Fix All works on the text as it is now, not on diagnostics from before an edit", async () => {
    const document = await openContent("if count == 1 {\n}\n");
    assert.equal((await refreshDiagnostics(document)).length, 1);

    // Shift the line, then run Fix All at once -- before the debounced
    // diagnostics run would have caught up with the edit.
    const editor = /** @type {vscode.TextEditor} */ (vscode.window.activeTextEditor);
    await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), "# note\n"));
    await vscode.commands.executeCommand("otterscript.fixAll");
    assert.equal(document.getText(), "# note\nif $count == 1 {\n}\n");
  });

  it("Fix All fixes every fixable diagnostic in one step", async () => {
    const document = await openContent("if count == 1 {\n}\nif $a & $b {\n}\n");
    assert.equal((await refreshDiagnostics(document)).length, 2);

    await vscode.commands.executeCommand("otterscript.fixAll");
    assert.equal(document.getText(), "if $count == 1 {\n}\nif $a && $b {\n}\n");
    assert.equal((await refreshDiagnostics(document)).length, 0);
  });

  it("offers Fix All as a source.fixAll action, for fixing on save", async () => {
    const document = await openContent("if count == 1 {\n}\nif $a & $b {\n}\n");
    /** @type {vscode.CodeAction[]} */
    const actions = await vscode.commands.executeCommand(
      "vscode.executeCodeActionProvider", document.uri, new vscode.Range(0, 0, 0, 0), "source.fixAll"
    );
    const fixAll = actions.find((a) => a.kind?.value === "source.fixAll.otterscript");
    assert.ok(fixAll?.edit, "offered with an edit");
    await vscode.workspace.applyEdit(fixAll.edit);
    assert.equal(document.getText(), "if $count == 1 {\n}\nif $a && $b {\n}\n");

    /** @type {vscode.CodeAction[]} */
    const quick = await vscode.commands.executeCommand(
      "vscode.executeCodeActionProvider", document.uri, new vscode.Range(0, 0, 0, 0), vscode.CodeActionKind.QuickFix.value
    );
    assert.ok(!quick.some((a) => a.kind?.value === "source.fixAll.otterscript"), "not in the lightbulb");
  });

  it("'Change to' fixes a misspelt function, operation and argument name", async () => {
    const document = await openContent('set $s = $Substrng($x, 1);\nCopy-Fils(To: "b");\nCopy-Files(Fomr: "a", To: "b");\nLog-Information $s;\n');
    for (const [code, title] of [
      ["unknown-scalar-function", "Change to '$Substring'"],
      ["unknown-operation", "Change to 'Copy-Files'"],
      ["unknown-argument", "Change to 'From'"],
    ]) {
      const diagnostic = (await refreshDiagnostics(document)).find((d) => codeOf(d) === code);
      assert.ok(diagnostic, code);
      const fix = (await quickFixes(document, diagnostic)).find((a) => a.title === title);
      assert.ok(fix?.edit, `${title} is offered`);
      await vscode.workspace.applyEdit(fix.edit);
    }
    assert.equal(document.getText(), 'set $s = $Substring($x, 1);\nCopy-Files(To: "b");\nCopy-Files(From: "a", To: "b");\nLog-Information $s;\n');
    assert.equal((await refreshDiagnostics(document)).length, 0);
  });

  it("'Add missing argument' adds a required argument to fill in, on its own line in a multi-line call", async () => {
    const document = await openContent('Jira::Create-Issue(\n    Title: "Broken build"\n);\n');
    const [diagnostic] = await refreshDiagnostics(document);
    assert.equal(codeOf(diagnostic), "missing-required-argument");
    const fix = (await quickFixes(document, diagnostic)).find((a) => a.title === "Add missing argument 'Type'");
    assert.ok(fix?.edit, "the fix is offered");
    await vscode.workspace.applyEdit(fix.edit);
    assert.equal(document.getText(), 'Jira::Create-Issue(\n    Title: "Broken build",\n    Type: \n);\n');
  });

  it("'Change card version' raises the card version to what the card needs", async () => {
    const document = await openFile(path.join(SAMPLES_DIR, "sample-card-version.otter"));
    const diagnostics = await refreshDiagnostics(document);
    assert.equal(diagnostics.length, 5);

    const fix = (await quickFixes(document, diagnostics[0])).find((a) => a.title === "Change card version to 1.5");
    assert.ok(fix?.edit, "the fix is offered");
    // The edit is never saved: afterEach reverts and closes the editor.
    await vscode.workspace.applyEdit(fix.edit);
    assert.ok(document.lineAt(positionOf(document, "\"version\": \"").line).text.includes("\"1.5\""));
    assert.equal((await refreshDiagnostics(document)).length, 0);
  });

  it("'Change to' replaces an Adaptive Card value that isn't allowed", async () => {
    const document = await openContent(
      "<% if $Notify { %>\n" +
      '{ "type": "AdaptiveCard", "version": "1.2", "body": [ { "type": "TextBlock", "text": "x", "weight": "bold" } ] }\n' +
      "<% } %>\n"
    );
    const [diagnostic] = await refreshDiagnostics(document);
    assert.equal(codeOf(diagnostic), "adaptivecard-invalid-value");

    const fix = (await quickFixes(document, diagnostic)).find((a) => a.title === "Change to 'bolder'");
    assert.ok(fix?.edit, "the fix is offered");
    await vscode.workspace.applyEdit(fix.edit);
    assert.ok(document.lineAt(1).text.includes('"weight": "bolder"'));
    assert.equal((await refreshDiagnostics(document)).length, 0);
  });

  it("'Change to' points a ToggleVisibility target at the closest element id", async () => {
    const document = await openContent(
      "<% if $Notify { %>\n" +
      '{ "type": "AdaptiveCard", "version": "1.2", "body": [ { "type": "TextBlock", "id": "details", "text": "x" } ],\n' +
      '  "actions": [ { "type": "Action.ToggleVisibility", "title": "More", "targetElements": [ "detials" ] } ] }\n' +
      "<% } %>\n"
    );
    const [diagnostic] = await refreshDiagnostics(document);
    assert.equal(codeOf(diagnostic), "adaptivecard-unknown-target");

    const fix = (await quickFixes(document, diagnostic)).find((a) => a.title === "Change to 'details'");
    assert.ok(fix?.edit, "the fix is offered");
    await vscode.workspace.applyEdit(fix.edit);
    assert.ok(document.lineAt(2).text.includes('[ "details" ]'));
    assert.equal((await refreshDiagnostics(document)).length, 0);
  });

  it("'Remove the comma' fixes a webhook body's JSON", async () => {
    const document = await openContent('<% set $title = "Build"; %>\n{\n  "text": $ToJson($title),\n}\n');
    const [diagnostic] = await refreshDiagnostics(document);
    assert.equal(codeOf(diagnostic), "template-json-syntax");
    assert.equal(diagnostic.message, "JSON doesn't allow a comma before '}'.");

    const fix = (await quickFixes(document, diagnostic)).find((a) => a.title === "Remove the comma");
    assert.ok(fix?.edit, "the fix is offered");
    await vscode.workspace.applyEdit(fix.edit);
    assert.equal(document.lineAt(2).text, '  "text": $ToJson($title)');
    assert.equal((await refreshDiagnostics(document)).length, 0);
  });

  it("checks calls of another file's module, with a fix for each problem", async () => {
    const document = await openContent("call Geret(name: a);\ncall Greet(nmae: a);\ncall Greet;\n");
    // They come once the workspace's modules have been read.
    const found = await waitFor(() => {
      const diagnostics = otterDiagnostics(document);
      return diagnostics.length >= 3 && diagnostics;
    }, "the module-call diagnostics");
    assert.deepEqual(found.map(codeOf).sort(), ["missing-required-argument", "unknown-argument", "unknown-module"]);
    for (const [code, title] of [["unknown-module", "Change to 'Greet'"], ["unknown-argument", "Change to 'name'"], ["missing-required-argument", "name"]]) {
      const titles = (await quickFixes(document, /** @type {vscode.Diagnostic} */ (found.find((d) => codeOf(d) === code)))).map((a) => a.title);
      assert.ok(titles.some((t) => t.includes(title)), `${code}: ${titles.join(", ")}`);
    }
  });

  it("creates a module that doesn't exist from a call of it", async () => {
    const document = await openContent("Log-Information a;\n\ncall NoSuchThing(name: a, Result => $r);\n");
    const range = new vscode.Range(positionOf(document, "NoSuchThing"), positionOf(document, "NoSuchThing"));
    // Offered once the workspace's modules have been read.
    const action = await waitFor(async () => {
      /** @type {vscode.CodeAction[]} */
      const actions = await vscode.commands.executeCommand("vscode.executeCodeActionProvider", document.uri, range);
      return actions.find((a) => a.title === "Create module 'NoSuchThing'");
    }, "the action");
    assert.ok(action.edit);
    await vscode.workspace.applyEdit(action.edit);
    assert.equal(document.getText().replace(/\r\n/g, "\n"),
      "Log-Information a;\n\nmodule NoSuchThing<$name, out $Result>\n{\n    \n}\n\ncall NoSuchThing(name: a, Result => $r);\n");
    const { active, isEmpty } = /** @type {vscode.TextEditor} */ (vscode.window.activeTextEditor).selection;
    assert.deepEqual([active.line, active.character, isEmpty], [4, 4, true], "the cursor is in the module's body");
    assert.deepEqual((await refreshDiagnostics(document)).filter((d) => codeOf(d) !== "unused-variable"), []);
  });
});
