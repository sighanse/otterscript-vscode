// @ts-check
/**
 * @fileoverview Integration tests for a script's indentation in a real
 * editor: Format Document, and VS Code's own Reindent Lines and Enter, which
 * go by the indentation rules in language-configuration.json.
 */

const assert = require("node:assert/strict");
const vscode = require("vscode");
const { closeAllEditors, openContent, waitFor } = require("./helpers");

/** A script with nested blocks and a multi-line call, as it should look. */
const SCRIPT = [
  "if $x == 1 {",
  "    Log-Information \"a (note\";",
  "    foreach $i in @(1, 2)",
  "    {",
  "        Copy-Files(",
  "            From: ${my dir},",
  "            To: $i",
  "        );",
  "    }",
  "} else {",
  "    # not a block {",
  "    Log-Information \"b\";",
  "}",
  "Log-Information \"end\";",
].join("\n");

/** {@link SCRIPT} without its indentation. */
const FLAT = SCRIPT.split("\n").map((line) => line.trimStart()).join("\n");

describe("indentation", () => {
  afterEach(closeAllEditors);

  for (const command of ["editor.action.formatDocument", "editor.action.reindentlines"]) {
    it(`${command} indents a script's blocks`, async () => {
      const document = await openContent(FLAT);
      await vscode.commands.executeCommand(command);
      await waitFor(() => document.getText() !== FLAT, "the edit");
      assert.equal(document.getText(), SCRIPT);
    });
  }

  it("reindents the blocks of a text template", async () => {
    const template = "<% if $x { %>\n    yes\n<% } else { %>\n    no\n<% } %>\nend";
    const flat = template.replace(/^ +/gm, "");
    const document = await openContent(flat);
    await vscode.commands.executeCommand("editor.action.reindentlines");
    await waitFor(() => document.getText() !== flat, "the edit");
    assert.equal(document.getText(), template);
  });

  it("indents the line after an opening brace on Enter, but not after a finished statement", async () => {
    const document = await openContent("if $x {");
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    const end = document.lineAt(0).range.end;
    editor.selection = new vscode.Selection(end, end);
    // Key by key, with a pause: VS Code moves a typed `}` back out only once
    // the lines before it are tokenized.
    const pause = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));
    await pause(500);
    for (const text of "\nFoo;\n}") {
      await vscode.commands.executeCommand("type", { text });
      await pause(50);
    }
    assert.equal(document.getText().replace(/\r\n/g, "\n"), "if $x {\n    Foo;\n}");
  });
});
