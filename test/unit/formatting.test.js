// @ts-check
/**
 * @fileoverview Unit tests for src/providers/formatting.js: the indentation
 * Format Document and Format Selection give a script, and what they leave
 * alone.
 *
 * Requires the vscode stub before formatting.js loads.
 */

require("../vscode-stub");

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { Range } = require("../vscode-stub");
const { makeDocument } = require("./fake-document");
const { captureRegistrations } = require("./fake-workspace");
const { computeFormattingEdits, registerFormatting } = require("../../src/providers/formatting.js");

const SPACES = { tabSize: 4, insertSpaces: true };

/**
 * `text` after formatting.
 *
 * @param {string} text
 * @param {{ tabSize: number, insertSpaces: boolean }} [options]
 * @param {any} [range] - The selection to format
 * @returns {string}
 */
function format(text, options = SPACES, range) {
  const lines = text.split("\n");
  for (const { range: { start, end }, newText } of computeFormattingEdits(/** @type {any} */ (makeDocument(text)), options, range)) {
    assert.equal(start.line, end.line);
    lines[start.line] = lines[start.line].slice(0, start.character) + newText + lines[start.line].slice(end.character);
  }
  return lines.join("\n");
}

/**
 * Asserts `text` without any indentation formats to `text`.
 *
 * @param {string[]} lines
 * @returns {void}
 */
function assertIndents(...lines) {
  assert.equal(format(lines.map((line) => line.trimStart()).join("\n")), lines.join("\n"));
}

describe("format a script", () => {
  it("indents blocks, with the brace on the same line or the next", () => {
    assertIndents(
      "if $x == 1 {",
      "    foreach $i in @l",
      "    {",
      "        Log-Information $i;",
      "    }",
      "} else {",
      "    Log-Information \"b\";",
      "}",
      "Log-Information \"end\";",
    );
  });

  it("indents comments with the code, and empties blank lines", () => {
    assert.equal(format("{\n# note\n   \nFoo;\n}"), "{\n    # note\n\n    Foo;\n}");
  });

  it("indents arguments, maps and vectors on lines of their own one step", () => {
    assertIndents(
      "Copy-Files(",
      "    From: $a,",
      "    To: %(",
      "        a: 1,",
      "        b: @(",
      "            1",
      "        )",
      "    )",
      ");",
    );
  });

  it("indents once for brackets opened on one line", () => {
    assertIndents("set $j = $ToJson(%(", "    a: 1", "));");
  });

  it("keeps arguments aligned with the first one, moving them with their line", () => {
    assert.equal(
      format("{\nCopy-Files(From: a,\n           To: b);\n}"),
      "{\n    Copy-Files(From: a,\n               To: b);\n}"
    );
  });

  it("keeps the distance of a statement's further lines", () => {
    assert.equal(
      format("  if $a == 1 &&\n     $b == 2 {\nFoo;\n  }"),
      "if $a == 1 &&\n   $b == 2 {\n    Foo;\n}"
    );
    assert.equal(
      format("Foo(\nText: $a +\n      $b,\nName: c\n);"),
      "Foo(\n    Text: $a +\n          $b,\n    Name: c\n);"
    );
  });

  it("doesn't take a braced variable's braces, or brackets in strings and comments, for a block's", () => {
    assertIndents("if ${my var} == \"{\" { # (", "    Foo ${my var};", "}");
  });

  it("uses tabs when the editor does, reading either", () => {
    assert.equal(format("{\n    {\n\tFoo;\n  }\n}", { tabSize: 4, insertSpaces: false }), "{\n\t{\n\t\tFoo;\n\t}\n}");
  });

  it("formats only the selected lines", () => {
    const text = "{\nA;\nB;\nC;\n}";
    assert.equal(format(text, SPACES, new Range(2, 0, 3, 0)), "{\nA;\n    B;\nC;\n}");
    assert.equal(format(text, SPACES, new Range(2, 0, 3, 1)), "{\nA;\n    B;\n    C;\n}");
  });
});

describe("format leaves alone", () => {
  it("lines that start inside a string", () => {
    const text = "{\nLog-Information \"a\n  b {\n c\";\nFoo >>x\n  y>>;\n}";
    assert.equal(format(text), "{\n    Log-Information \"a\n  b {\n c\";\n    Foo >>x\n  y>>;\n}");
  });

  it("a line that closes a string, and what lines up with it", () => {
    const text = "{\nFoo(\nA: >>x\n    y>>, B: >>z\n  w>>\n);\n}";
    const formatted = "{\n    Foo(\n        A: >>x\n    y>>, B: >>z\n  w>>\n    );\n}";
    assert.equal(format(text), formatted);
    assert.equal(format(formatted), formatted);
  });

  it("the shape of a block comment", () => {
    assert.equal(format("{\n/* a\n * b\n */\nFoo;\n}"), "{\n    /* a\n     * b\n     */\n    Foo;\n}");
  });

  it("a text template", () => {
    assert.equal(format("<% if $x { %>\n  text\n<% } %>"), "<% if $x { %>\n  text\n<% } %>");
  });

  it("a template whose tags all follow an unquoted `#` or `//`, or an open quote", () => {
    for (const text of ["# See <% $x %>\n\n    code\n  - item", "http://a/<% $x %>\n  b", "'quoted <% $x %>\n  b"]) assert.equal(format(text), text);
  });

  it("a script whose brackets don't match", () => {
    for (const text of ["{\nFoo;", "Foo;\n  }", "{\nFoo(;\n}"]) assert.equal(format(text), text);
  });

  it("the sample scripts, already formatted", () => {
    const source = fs.readFileSync(path.join(__dirname, "..", "sample-valid.otter"), "utf8");
    assert.equal(format(source), source);
  });
});

describe("registerFormatting", () => {
  it("formats nothing when turned off", () => {
    const settings = /** @type {any} */ ({ formattingEnabled: true });
    const { providers } = captureRegistrations(() => { registerFormatting(settings); });
    const document = makeDocument("{\nFoo;\n}");
    const all = () => [
      providers.DocumentFormattingEditProvider[0].provideDocumentFormattingEdits(document, SPACES).length,
      providers.DocumentRangeFormattingEditProvider[0].provideDocumentRangeFormattingEdits(document, new Range(1, 0, 1, 1), SPACES).length,
    ];
    assert.deepEqual(all(), [1, 1]);
    settings.formattingEnabled = false;
    assert.deepEqual(all(), [0, 0]);
  });
});
