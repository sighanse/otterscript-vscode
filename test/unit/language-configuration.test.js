// @ts-check
/**
 * @fileoverview Unit tests for language-configuration.json's indentation
 * rules: each pattern works on one line, but only together do they put a
 * closing bracket back where its opening one was.
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const { indentationRules } = require("../../language-configuration.json");
const { assertLinearTime } = require("./timing");

const increase = new RegExp(indentationRules.increaseIndentPattern);
const decrease = new RegExp(indentationRules.decreaseIndentPattern);

/**
 * Asserts Reindent Lines, as VS Code applies the rules, leaves `lines`, which
 * start out without any indentation, as they are here.
 *
 * @param {string[]} lines
 * @returns {void}
 */
function assertReindents(...lines) {
  let level = 0;
  const result = lines.map((line) => {
    const text = line.trimStart();
    if (decrease.test(text)) level = Math.max(0, level - 1);
    const indented = "    ".repeat(level) + text;
    if (increase.test(text)) level++;
    return indented;
  });
  assert.deepEqual(result, lines);
}

describe("indentationRules", () => {
  it("indents blocks, with the brace on the same line or the next", () => {
    assertReindents("if $x == 1 {", "    Foo;", "} else {", "    Bar;", "}", "foreach $a in @b", "{", "    Foo;", "}", "Baz;");
  });

  it("indents the arguments after one on the first line", () => {
    assertReindents("{", "    Copy-Files(From: \"a (b\",", "        To: 'c'", "    );", "    Foo;", "}");
    assertReindents("Foo($Bar(1),", "    2", ");", "Foo($A($B(1), 2), @(3),", "    4", ");", "set %m = %(a: @(1, 2),", "    b: 3", ");");
  });

  it("indents after a trailing comment, whatever is in it", () => {
    assertReindents("if $x { # don't (", "    Foo; // see {", "    Bar(1); # \"", "}", "if $y { /* it's */", "    Foo;", "}");
  });

  it("doesn't indent after closed brackets, or ones in a string or comment", () => {
    assertReindents("Foo($Bar(1), 2);", "Log \"a (\";", "Log 'say `'(', b;", "Log \"C:\\(\\\";", "# if {", "// (", "Log ${my var};", "Foo;");
  });

  it("indents the code of a template's tags", () => {
    assertReindents("<% if $x { %>", "    <b class=\"a\">It's</b>", "<% } %>", "It's <% if $x { %>", "    a", "<% } %>");
  });

  it("takes time in proportion to a line's length", () => {
    for (const part of ["(", "(a", "()", "((", "\"", "'(", "{\"a\"", "/", "/*", "a'", "(()", "\\", "`", ":/a", ":/**/", ":/**/a", "://a"]) {
      const line = part.repeat(3000);
      assert.deepEqual(assertLinearTime(() => { increase.test(line); return []; }), [], part);
    }
  });
});
