// @ts-check
/**
 * @fileoverview Unit tests for src/scanner.js — the vscode-free text-scanning
 * primitives that the rest of the extension builds on.
 *
 * These cover the character-classification logic (strings, line/block comments,
 * swim-strings) that has historically regressed, the `<% %>` text-template
 * helpers, the variable index, the operation-argument and module-name
 * helpers, the `with` / `await` scan and the backward scans from a word. No
 * `vscode` shim is required: scanner.js has no VS Code dependency.
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { assertLinearTime } = require("./timing");

const {
  createCodeScanState,
  findExecutionDirectives,
  createTemplateScanState,
  isUnescapedQuoteAt,
  scanLineState,
  maskNonCodeSpans,
  advanceScanState,
  maskOutsideTemplateTags,
  documentUsesTemplateTags,
  findTemplateTagDelimiters,
  findBalancedParenEnd,
  findEmbeddedExpressionEnd,
  isInStringOrComment,
  getActiveParameterIndex,
  splitSignatureParameters,
  maskCommentSpans,
  maskComments,
  findOperationArgumentContext,
  parseModuleParameters,
  indexVariableOccurrences,
  variableKey,
  variableName,
  blankClosedGroups,
  MODULE_NAME_TOKEN_REGEX,
  MODULE_DECLARATION_REGEX,
  MODULE_CALL_TARGET_REGEX,
  MODULE_CALL_TARGET_GLOBAL_REGEX,
  isModuleDeclarationContext,
  isModuleCallContext,
  findModuleDeclarations,
  findTopLevelCommas,
  namespaceBefore,
  isStatementStart,
} = require("../../src/scanner.js");

/**
 * Every reference to one variable in `text`, from the occurrence index.
 *
 * @param {string} text
 * @param {string} sigil
 * @param {string} name
 * @returns {import("../../src/scanner.js").VariableOccurrence[]}
 */
const findVariableOccurrences = (text, sigil, name) => indexVariableOccurrences(text).get(variableKey(sigil, name)) ?? [];

// ============================================================
// createCodeScanState
// ============================================================

describe("createCodeScanState", () => {
  it("returns a fresh, fully-reset state", () => {
    assert.deepEqual(createCodeScanState(), {
      inString: false,
      quote: null,
      inBlockComment: false,
      swimDelimiter: null,
    });
  });

  it("returns a distinct object each call", () => {
    const a = createCodeScanState();
    const b = createCodeScanState();
    assert.notEqual(a, b);
    a.inString = true;
    assert.equal(b.inString, false);
  });
});

// ============================================================
// isUnescapedQuoteAt
// ============================================================

describe("isUnescapedQuoteAt", () => {
  it("is true when no backtick precedes the quote", () => {
    assert.equal(isUnescapedQuoteAt('a"', 1), true);
  });

  it("is true at index 0", () => {
    assert.equal(isUnescapedQuoteAt('"abc"', 0), true);
  });

  it("is false with an odd number of preceding backticks — the quote is escaped", () => {
    assert.equal(isUnescapedQuoteAt('a`"', 2), false);
    assert.equal(isUnescapedQuoteAt('a```"', 4), false);
  });

  it("is true with an even number of them — the backtick is escaped, not the quote", () => {
    assert.equal(isUnescapedQuoteAt('a``"', 3), true);
  });

  it("is true after a backslash, unless that is the escape character asked for", () => {
    assert.equal(isUnescapedQuoteAt('a\\"', 2), true);
    assert.equal(isUnescapedQuoteAt('a\\"', 2, "\\"), false);
    assert.equal(isUnescapedQuoteAt('a\\\\"', 3, "\\"), true);
  });
});

// ============================================================
// maskNonCodeSpans
// ============================================================

describe("maskNonCodeSpans", () => {
  /** @param {string} line */
  const mask = (line) => maskNonCodeSpans(line, createCodeScanState());

  /**
   * Builds the expected mask by replacing `[start, end)` of `s` with spaces —
   * clearer and less error-prone than hand-counting space runs.
   *
   * @param {string} s
   * @param {number} start
   * @param {number} end
   * @returns {string}
   */
  const blank = (s, start, end) => s.slice(0, start) + " ".repeat(end - start) + s.slice(end);

  it("leaves plain code untouched", () => {
    assert.equal(mask("set $x = 1 + 2;"), "set $x = 1 + 2;");
  });

  it("preserves length for every input", () => {
    for (const line of [
      'a = "hello" + b',
      "x # trailing comment",
      "/* block */ code",
      "code // eol",
      "v = >END> body",
    ]) {
      assert.equal(maskNonCodeSpans(line, createCodeScanState()).length, line.length);
    }
  });

  it("blanks a double-quoted string including its quotes", () => {
    const line = 'a = "b c" + d';
    assert.equal(mask(line), blank(line, 4, 9));
  });

  it("blanks a single-quoted string", () => {
    const line = "a = 'b c' + d";
    assert.equal(mask(line), blank(line, 4, 9));
  });

  it("blanks a '#' line comment through end of line", () => {
    const line = 'code # comment "not a string"';
    assert.equal(mask(line), blank(line, line.indexOf("#"), line.length));
  });

  it("blanks a '//' line comment through end of line", () => {
    const line = "code // comment";
    assert.equal(mask(line), blank(line, line.indexOf("//"), line.length));
  });

  it("blanks a single-line block comment", () => {
    const line = "a /* c */ b";
    assert.equal(mask(line), blank(line, 2, 9));
  });

  it("does not treat '#' inside a string as a comment", () => {
    const line = 'x = "a # b" y';
    assert.equal(mask(line), blank(line, 4, 11));
  });

  it("keeps a string open across an escaped quote", () => {
    // "a`"b" is one 6-char string literal; the space + tail are code.
    const line = '"a`"b" tail';
    assert.equal(mask(line), blank(line, 0, 6));
  });

  it("carries block-comment state across lines", () => {
    const state = createCodeScanState();
    const first = maskNonCodeSpans("start /* open", state);
    assert.equal(first, "start        ");
    assert.equal(state.inBlockComment, true);

    const second = maskNonCodeSpans("still comment */ end", state);
    assert.equal(second, "                 end");
    assert.equal(state.inBlockComment, false);
  });

  it("carries swim-string state across lines", () => {
    const state = createCodeScanState();
    maskNonCodeSpans("x = >END> body", state);
    assert.equal(state.swimDelimiter, ">END>");

    const closed = maskNonCodeSpans("more body >END> ;", state);
    assert.equal(closed, "                ;");
    assert.equal(state.swimDelimiter, null);
  });

  it("masks an inline swim-string with a bare '>>' delimiter", () => {
    assert.equal(maskNonCodeSpans("a >>y>> b", createCodeScanState()), "a       b");
  });

  it("does not start a swim-string when the delimiter body exceeds 5 chars", () => {
    const line = "a >TOOLONG> b";
    assert.equal(maskNonCodeSpans(line, createCodeScanState()), line);
  });
});

// ============================================================
// scanLineState / advanceScanState  (state-only, no output buffer)
// ============================================================

describe("scanLineState (state-only mode)", () => {
  it("advances state without allocating output when chars is null", () => {
    const state = createCodeScanState();
    scanLineState('open "string', state, null);
    assert.equal(state.inString, true);
    assert.equal(state.quote, '"');
  });

  it("produces the same end-state as maskNonCodeSpans", () => {
    const line = "a = 'unterminated";
    const viaMask = createCodeScanState();
    maskNonCodeSpans(line, viaMask);
    const viaState = createCodeScanState();
    scanLineState(line, viaState, null);
    assert.deepEqual(viaState, viaMask);
  });
});

describe("advanceScanState", () => {
  it("mutates state in place and returns nothing", () => {
    const state = createCodeScanState();
    const result = advanceScanState("code /* open", state);
    assert.equal(result, undefined);
    assert.equal(state.inBlockComment, true);
  });

  it("matches maskNonCodeSpans end-state line for line", () => {
    const lines = ["first /* a", "second", "third */ done", 'x = "q'];
    const a = createCodeScanState();
    const b = createCodeScanState();
    for (const line of lines) {
      advanceScanState(line, a);
      maskNonCodeSpans(line, b);
      assert.deepEqual(a, b);
    }
  });
});

// ============================================================
// isInStringOrComment
// ============================================================

describe("isInStringOrComment", () => {
  it("is false for a position in ordinary code", () => {
    assert.equal(isInStringOrComment("if $x == 5", 5), false);
  });

  it("is true for a position inside an open string", () => {
    assert.equal(isInStringOrComment('a = "bcd', 6), true);
  });

  it("is true for a position inside a '#' comment", () => {
    assert.equal(isInStringOrComment("code # note", 8), true);
  });

  it("is true for a position inside a '//' comment", () => {
    assert.equal(isInStringOrComment("code // note", 9), true);
  });

  it("is false once a string has closed before the position", () => {
    assert.equal(isInStringOrComment('"done" here', 9), false);
  });

  it("respects a carried block-comment state", () => {
    const carried = createCodeScanState();
    carried.inBlockComment = true;
    assert.equal(isInStringOrComment("anything at all", 4, carried), true);
  });

  it("does not mutate the caller's carried state", () => {
    const carried = createCodeScanState();
    carried.inString = true;
    carried.quote = '"';
    isInStringOrComment('closes" then code', 16, carried);
    assert.equal(carried.inString, true, "caller state must be treated as read-only");
  });

  it("clamps a position past end of line", () => {
    assert.equal(isInStringOrComment("short", 999), false);
  });

  it("reports an unterminated string at end of line via the trailing state check", () => {
    assert.equal(isInStringOrComment('x = "open', 9), true);
  });

  it("detects a block comment that opens on the same line", () => {
    assert.equal(isInStringOrComment("code /* note here", 10), true);
  });

  it("detects a swim-string that opens on the same line", () => {
    assert.equal(isInStringOrComment("code >END> body", 12), true);
  });

  it("honours a carried swim-string that is still open at the position", () => {
    const carried = createCodeScanState();
    carried.swimDelimiter = ">END>";
    assert.equal(isInStringOrComment("still inside the swim", 8, carried), true);
  });

  it("sees a carried swim-string close before the position", () => {
    const carried = createCodeScanState();
    carried.swimDelimiter = ">END>";
    assert.equal(isInStringOrComment("body >END> then code", 16, carried), false);
  });
});

// ============================================================
// splitSignatureParameters
// ============================================================

describe("splitSignatureParameters", () => {
  it("splits a parameter list at top-level commas", () => {
    assert.deepEqual(splitSignatureParameters("$Substring(text, start, (length))"), ["text", "start", "(length)"]);
  });

  it("keeps commas inside (), [] and {} together", () => {
    assert.deepEqual(
      splitSignatureParameters("Post-Http(Url: a, [Options: (x, y)], {b, c})"),
      ["Url: a", "[Options: (x, y)]", "{b, c}"]
    );
  });

  it("has no parameters for an empty list or no parentheses", () => {
    assert.deepEqual(splitSignatureParameters("$ServerName()"), []);
    assert.deepEqual(splitSignatureParameters("$WorkingDirectory"), []);
  });
});

// ============================================================
// getActiveParameterIndex
// ============================================================

describe("getActiveParameterIndex", () => {
  it("is 0 for empty argument text", () => {
    assert.equal(getActiveParameterIndex(""), 0);
  });

  it("counts top-level commas", () => {
    assert.equal(getActiveParameterIndex("a, b"), 1);
    assert.equal(getActiveParameterIndex("a, b, c"), 2);
  });

  it("ignores commas nested in parentheses", () => {
    assert.equal(getActiveParameterIndex("f(a, b), c"), 1);
  });

  it("ignores commas nested in brackets and braces", () => {
    assert.equal(getActiveParameterIndex("[a, b], {c: 1, d: 2}, e"), 2);
  });

  it("ignores commas inside strings", () => {
    assert.equal(getActiveParameterIndex("'a,b', c"), 1);
    assert.equal(getActiveParameterIndex('"x, y, z", q'), 1);
  });

  it("handles an escaped quote inside a string without ending it", () => {
    assert.equal(getActiveParameterIndex('"a`",b", c'), 1);
    assert.equal(getActiveParameterIndex('"C:\\\\a\\\\", c'), 1);
    assert.equal(getActiveParameterIndex("it's, c"), 1);
  });
});

// ============================================================
// Module-name regexes & context predicates
// ============================================================

describe("module-name regexes", () => {
  it("MODULE_DECLARATION_REGEX captures the declared name", () => {
    assert.equal("module DeployApp".match(MODULE_DECLARATION_REGEX)?.[1], "DeployApp");
    assert.equal("  module  With-Dash".match(MODULE_DECLARATION_REGEX)?.[1], "With-Dash");
  });

  it("MODULE_DECLARATION_REGEX does not match a non-declaration line", () => {
    assert.equal(MODULE_DECLARATION_REGEX.test("call DeployApp"), false);
  });

  it("MODULE_CALL_TARGET_REGEX captures the target, with or without a raft prefix", () => {
    assert.equal("call DeployApp".match(MODULE_CALL_TARGET_REGEX)?.[1], "DeployApp");
    assert.equal("call MyRaft::DeployApp".match(MODULE_CALL_TARGET_REGEX)?.[1], "DeployApp");
  });

  it("MODULE_CALL_TARGET_GLOBAL_REGEX finds every call target on a line", () => {
    const found = [
      ...("call A(); call R::B()".matchAll(MODULE_CALL_TARGET_GLOBAL_REGEX)),
    ].map((m) => m[1]);
    assert.deepEqual(found, ["A", "B"]);
  });

  it("MODULE_NAME_TOKEN_REGEX matches a leading identifier token", () => {
    assert.equal("Foo-Bar rest".match(MODULE_NAME_TOKEN_REGEX)?.[0], "Foo-Bar");
  });
});

describe("isModuleDeclarationContext", () => {
  it("is true immediately after 'module '", () => {
    const line = "module ";
    assert.equal(isModuleDeclarationContext(line, line.length), true);
  });

  it("is false in a 'call' context", () => {
    const line = "call ";
    assert.equal(isModuleDeclarationContext(line, line.length), false);
  });
});

describe("isModuleCallContext", () => {
  it("is true immediately after 'call '", () => {
    const line = "call ";
    assert.equal(isModuleCallContext(line, line.length), true);
  });

  it("is true immediately after a raft prefix 'call Raft::'", () => {
    const line = "call Raft::";
    assert.equal(isModuleCallContext(line, line.length), true);
  });

  it("is false mid-identifier", () => {
    const line = "call Dep";
    assert.equal(isModuleCallContext(line, line.length), false);
  });
});

// ============================================================
// findModuleDeclarations
// ============================================================

describe("findModuleDeclarations", () => {
  it("finds every module declaration with its 0-based line and column", () => {
    const text = [
      "Log-Information 'start';",
      "module DeployApp {",
      "  call Helper;",
      "}",
      "  module  Indented-One <out $x=\"\"> {",
      "}",
    ].join("\n");
    assert.deepEqual(findModuleDeclarations(text), [
      { name: "DeployApp", line: 1, character: 7, params: [] },
      { name: "Indented-One", line: 4, character: 10, params: [{ name: "x", sigil: "$", direction: "out", optional: true }] },
    ]);
  });

  it("returns an empty array when there are no declarations", () => {
    assert.deepEqual(findModuleDeclarations("call DeployApp;\nLog-Error 'x';"), []);
  });

  it("reads the parameters, or none at all from a list it can't read in full", () => {
    const params = (/** @type {string} */ text) => findModuleDeclarations(text)[0].params?.map((p) => p.name + (p.optional ? "?" : ""));
    assert.deepEqual(params("module A\n<\n  $One, # the first\n  $Two = \"a > b, c\",\n>\n{\n}"), ["One", "Two?"]);
    assert.deepEqual(params("module A<> {\n}"), []);
    assert.equal(params("module A<$One, Two> {\n}"), undefined, "a part that is no parameter");
    assert.equal(params("module A<Two, $One> {\n}"), undefined, "also when a parameter follows it");
    assert.equal(params("module A<$One\n{\n}"), undefined, "no closing '>'");
  });

  it("handles CRLF line endings (raw file reads)", () => {
    const hits = findModuleDeclarations("module A {\r\n}\r\nmodule B {\r\n}\r\n");
    assert.deepEqual(hits.map((h) => [h.name, h.line]), [["A", 0], ["B", 2]]);
  });

  it("ignores 'module' text inside strings, comments and swim-strings", () => {
    const text = [
      "$s = \"module NotReal\";",
      "# module AlsoNotReal",
      "/* module StillNo",
      "   module NopeEither */",
      "$doc = >>module InSwim>>;",
      "module TheRealOne {",
    ].join("\n");
    assert.deepEqual(findModuleDeclarations(text), [
      { name: "TheRealOne", line: 5, character: 7, params: [] },
    ]);
  });

  it("reports at most one declaration per line", () => {
    const hits = findModuleDeclarations("module First module Second");
    assert.deepEqual(hits, [{ name: "First", line: 0, character: 7, params: [] }]);
  });

  it("does not match a bare 'module' keyword with no name", () => {
    assert.deepEqual(findModuleDeclarations("module\nmodule "), []);
  });
});

// ============================================================
// maskOutsideTemplateTags — <% ... %> spans
// ============================================================

describe("maskOutsideTemplateTags", () => {
  /**
   * @param {string} line
   * @param {ReturnType<typeof createTemplateScanState>} [st]
   */
  const mask = (line, st = createTemplateScanState()) => maskOutsideTemplateTags(line, st);

  it("keeps only the tag body on a single-line tag; blanks text and delimiters", () => {
    const out = mask("text <% code %> more");
    assert.equal(out.length, "text <% code %> more".length);
    assert.equal(out.trimEnd().trimStart(), "code");
    assert.ok(!out.includes("<%") && !out.includes("%>"));
    assert.ok(!out.includes("text") && !out.includes("more"));
  });

  it("blanks the whole line when there is no tag and no carried state", () => {
    assert.equal(mask('  "type": "TextBlock",  ').trim(), "");
  });

  it("carries an open tag across lines", () => {
    const st = createTemplateScanState();
    const a = maskOutsideTemplateTags("foo <% if $x {", st);
    assert.equal(st.inTemplateTag, true);
    assert.equal(a.trim(), "if $x {");
    const b = maskOutsideTemplateTags("  set $y = 1", st);
    assert.equal(b.trim(), "set $y = 1"); // still inside the tag
    const c = maskOutsideTemplateTags("} %> trailing text", st);
    assert.equal(st.inTemplateTag, false);
    assert.equal(c.trim(), "}");
    assert.ok(!c.includes("trailing"));
  });

  it("does not let a '%>' inside a tag-body string close the tag", () => {
    const out = mask('<% Log-Information "a %> b" %> X');
    assert.ok(out.includes('"a %> b"'), out);
    assert.ok(!out.includes("X"));
  });

  it("does not treat a '<%' inside a literal-text string as a tag opener", () => {
    const st = createTemplateScanState();
    const out = maskOutsideTemplateTags('"note": "use <% %> here", "x": 1', st);
    assert.equal(st.inTemplateTag, false);
    assert.equal(out.trim(), "");
  });

  it("does not close a tag on a '%>' inside a tag-body '#' comment", () => {
    const st = createTemplateScanState();
    maskOutsideTemplateTags("<% $x # note with %> in it", st);
    assert.equal(st.inTemplateTag, true);
    maskOutsideTemplateTags("$y %>", st);
    assert.equal(st.inTemplateTag, false);
  });

  it("does not close a tag on a '%>' inside a multi-line block comment", () => {
    const st = createTemplateScanState();
    maskOutsideTemplateTags("<% $x /*  a %>", st);
    assert.equal(st.inTemplateTag, true);
    const out = maskOutsideTemplateTags("still %> comment */ $z %>", st);
    assert.equal(st.inTemplateTag, false);
    assert.ok(out.includes("$z"));
  });

  it("does not close a tag on a '%>' inside a tag-body swim-string", () => {
    const st = createTemplateScanState();
    const out = maskOutsideTemplateTags("<% Log-Information >>a %> b>> %>", st);
    assert.equal(st.inTemplateTag, false);
    assert.ok(out.includes("Log-Information"));
  });

  it("handles two tags on one line", () => {
    const out = mask("a <% one %> b <% two %> c");
    assert.equal(out.replace(/\s+/g, " ").trim(), "one two");
  });

  it("is length-preserving", () => {
    for (const line of ["", "<%%>", "plain", "<% x", "y %>", "<% a %> <% b %>"]) {
      assert.equal(mask(line).length, line.length, JSON.stringify(line));
    }
  });

  // ----------------------------------------------------------------
  // Embedded `$` value expressions in literal text (no <% %> needed)
  // ----------------------------------------------------------------

  it("keeps a bare $Name(args) call embedded in literal text", () => {
    const out = mask('{ "value": $ToJson($x, $y) },');
    assert.ok(out.includes("$ToJson($x, $y)"), out);
    assert.ok(!out.includes('"value"') && !out.includes("{"));
    assert.equal(out.trimEnd().endsWith(")"), true, out); // trailing ',' blanked
  });

  it("keeps a bare $Name / $Name.Prop.Chain variable reference", () => {
    const out = mask("* $p.Name and $p.AffectedVersions here");
    assert.ok(out.includes("$p.Name"), out);
    assert.ok(out.includes("$p.AffectedVersions"), out);
    assert.ok(!out.includes("here"));
  });

  it("keeps a $(expression) wrapper", () => {
    const out = mask("note: $(@list[0]) end");
    assert.ok(out.includes("$(@list[0])"), out);
    assert.ok(!out.includes("note") && !out.includes("end"));
  });

  it("keeps a call argument containing a nested map/vector literal", () => {
    const out = mask('{ "v": $ToJson(%( a: $x, b: $y )) }');
    assert.ok(out.includes("$ToJson(%( a: $x, b: $y ))"), out);
  });

  it("does not let a ')' inside a call's string argument end the call early", () => {
    const out = mask('$ToJson("weird)paren") tail');
    assert.ok(out.includes('$ToJson("weird)paren")'), out);
    assert.ok(!out.includes("tail"));
  });

  it("treats an unclosed call on the line as plain literal text (falls back to blank)", () => {
    const out = mask('{ "a": $ToJson($x, "b": 1 }');
    // The outer $ToJson( never finds its ')' on this line, so it's blanked --
    // but the bare $x inside it is then seen fresh and kept, same as any bare
    // variable reference would be.
    assert.ok(!out.includes("ToJson"), out);
    assert.ok(out.includes("$x"), out);
  });

  it("does not treat '$' followed by a digit (e.g. a price) as an expression", () => {
    assert.equal(mask("Costs $5.00 today").trim(), "");
  });

  it("does not recognize an embedded expression inside a literal-text string", () => {
    const st = createTemplateScanState();
    const out = maskOutsideTemplateTags('"note: $ToJson($x) inline" tail', st);
    assert.equal(out.trim(), "");
  });

  it("is length-preserving with embedded expressions present", () => {
    for (const line of ["$ToJson($x, $y)", '{ "v": $ToJson($x) },', "a $Name(1, (2), 3) b"]) {
      assert.equal(mask(line).length, line.length, JSON.stringify(line));
    }
  });

  it("sees a tag after an apostrophe in prose", () => {
    assert.equal(mask("It's <% $x %> today").trim(), "$x");
    assert.equal(mask("Don't forget: <% Log-Information hi; %>").trim(), "Log-Information hi;");
    assert.equal(mask("the users' list: <% $x %>").trim(), "$x");
    assert.equal(mask("$PackageName's <% $x %>").replace(/\s+/g, " ").trim(), "$PackageName $x");
    assert.equal(mask("$(%p.Name)'s <% $x %>").replace(/\s+/g, " ").trim(), "$(%p.Name) $x");
    assert.equal(mask("H\u00e5kon p\u00e5's <% $x %>").trim(), "$x", "any letter, not only ASCII");
  });

  it("still skips a tag in a single-quoted string", () => {
    assert.equal(mask("title='<% no %>' <% $x %>").trim(), "$x");
    assert.equal(mask("('<% no %>') <% $x %>").trim(), "$x");
  });
});

// ============================================================
// findBalancedParenEnd / findEmbeddedExpressionEnd
// ============================================================

describe("findBalancedParenEnd", () => {
  it("finds the matching ')' skipping nested parens", () => {
    const line = "$Foo(a, (b, c), d) tail";
    assert.equal(findBalancedParenEnd(line, 4), line.indexOf(") tail"));
  });

  it("skips a ')' inside a quoted string argument", () => {
    const line = '$Foo("a)b") tail';
    assert.equal(findBalancedParenEnd(line, 4), line.indexOf(") tail"));
  });

  it("returns -1 when unclosed on the line", () => {
    assert.equal(findBalancedParenEnd("$Foo(a, b", 4), -1);
  });
});

describe("findEmbeddedExpressionEnd", () => {
  it("matches $Name(args)", () => {
    const line = "$ToJson($x, $y) tail";
    assert.equal(findEmbeddedExpressionEnd(line, 0), line.indexOf(" tail"));
  });

  it("matches $(expression)", () => {
    const line = "$(@list[0]) tail";
    assert.equal(findEmbeddedExpressionEnd(line, 0), line.indexOf(" tail"));
  });

  it("matches a bare $Name with a property chain", () => {
    const line = "$p.Name.Sub tail";
    assert.equal(findEmbeddedExpressionEnd(line, 0), line.indexOf(" tail"));
  });

  it("matches a bare $Name with no call and no chain", () => {
    const line = "$x tail";
    assert.equal(findEmbeddedExpressionEnd(line, 0), line.indexOf(" tail"));
  });

  it("returns -1 for '$' not followed by an identifier or '('", () => {
    assert.equal(findEmbeddedExpressionEnd("$5.00", 0), -1);
    assert.equal(findEmbeddedExpressionEnd("$ x", 0), -1);
    assert.equal(findEmbeddedExpressionEnd("$", 0), -1);
  });

  it("returns -1 when a $Name(...) call is unclosed on the line", () => {
    assert.equal(findEmbeddedExpressionEnd("$ToJson($x, ", 0), -1);
  });
});

// ============================================================
// documentUsesTemplateTags
// ============================================================

describe("documentUsesTemplateTags", () => {
  it("is true for a real <% ... %> pair", () => {
    assert.equal(documentUsesTemplateTags("a <% b %> c"), true);
  });

  it("is true after an apostrophe in prose", () => {
    assert.equal(documentUsesTemplateTags("It's here:\n<% if $x { %>\nyes\n<% } %>"), true);
  });

  it("is true for a tag right before a short HTML element", () => {
    // `><b>` after the `%` looks like a swim string's opening fish.
    assert.equal(documentUsesTemplateTags("<% if $x { %><b>yes</b>"), true);
  });

  it("is true when the tags span lines", () => {
    assert.equal(documentUsesTemplateTags("<%\n  foreach $x in @y {\n%>\n<% } %>"), true);
  });

  it("does not count a '%>' that precedes the first '<%'", () => {
    assert.equal(documentUsesTemplateTags("%> <%"), false);
    assert.equal(documentUsesTemplateTags("close %> first\nthen open <%"), false);
  });

  it("is true for tags that all follow a # or //, or are all in quotes, in text that isn't a script", () => {
    for (const text of [
      "heading # 3   <% if $x { %>y<% } %>",
      "See http://a.b/<% $x %> for more",
      "# Release <% $Name %>\r\n\r\nOut now (finally",
      "color #<% $c %>;\n{",
      '<a href="<% $url %>">x (</a>',
      '{\n  "text": "say \\"hi\\" <% $Name %>"\n}',
      "If you like # <% $x %>\nread this",
    ]) assert.equal(documentUsesTemplateTags(text), true, text);
  });

  it("is false for a script that only shows tags in its comments or strings", () => {
    for (const text of [
      "# example: <% foreach $x in @y { %>..<% } %>",
      "# <% $x %>\nset $x = 1; # why\nLog-Information $x (",
      "# <% $x %>\nif $x\n\n# then\n{\n",
      "/* <%\n%> */\nForeach $x in @y {",
      "} else { # <% $x %>",
      '# <% $x %>\nset $x = "not closed',
      "Copy-Files\n(\n  From: a, # <% $x %>\n  To: b\n);",
    ]) assert.equal(documentUsesTemplateTags(text), false, text);
  });

  it("is false for a script with a string that ends in a backslash before a tag in another", () => {
    const script = 'module Deploy<$a>\n{\n  Copy-Files(From: "C:\\src\\", To: $a, Note: "<% x %>");\n}\n';
    assert.equal(documentUsesTemplateTags(script), false);
    assert.deepEqual(findModuleDeclarations(script).map((m) => m.name), ["Deploy"]);
    // The same quotes in JSON, where the backslash escapes them.
    assert.equal(documentUsesTemplateTags('{ "t": "say \\"hi\\"", "u": "<% $x %>" }'), true);
  });

  it("documented limitation: hidden tags are missed when a line of the text ends as a statement", () => {
    assert.equal(documentUsesTemplateTags("a # <% $x %>\nfirst;\nsecond"), false);
  });

  it("takes time linear in the text when every tag is hidden", () => {
    assert.equal(assertLinearTime(() => documentUsesTemplateTags("see # <% $x %>\nif this      \n\n".repeat(20000))), true);
  });

  it("is false for plain OtterScript", () => {
    assert.equal(documentUsesTemplateTags("if $x {\n  Log-Information $x;\n}\n"), false);
  });

  it("does not count a '<%' inside a string literal", () => {
    assert.equal(documentUsesTemplateTags('$s = "<% not a tag %>";'), false);
  });

  it("does not count a '<%' inside a comment", () => {
    assert.equal(documentUsesTemplateTags("# <% commented out %>"), false);
    assert.equal(documentUsesTemplateTags("/* <% block %> */"), false);
  });

  it("is false for an unclosed '<%' or a stray '%>'", () => {
    assert.equal(documentUsesTemplateTags("<% no close here"), false);
    assert.equal(documentUsesTemplateTags("no open here %>"), false);
    assert.equal(documentUsesTemplateTags(""), false);
  });
});

// ============================================================
// findTemplateTagDelimiters
// ============================================================

describe("findTemplateTagDelimiters", () => {
  it("returns open/close delimiters in source order", () => {
    assert.deepEqual(findTemplateTagDelimiters("a <% b %> c <% d %>"), [
      { index: 2, open: true },
      { index: 7, open: false },
      { index: 12, open: true },
      { index: 17, open: false },
    ]);
  });

  it("finds a lone opener or a lone closer", () => {
    assert.deepEqual(findTemplateTagDelimiters("x <% y"), [{ index: 2, open: true }]);
    assert.deepEqual(findTemplateTagDelimiters("y %> x"), [{ index: 2, open: false }]);
  });

  it("returns [] for a line with no delimiters", () => {
    assert.deepEqual(findTemplateTagDelimiters('  "type": "TextBlock",'), []);
  });

  it("handles an empty tag <%%>", () => {
    assert.deepEqual(findTemplateTagDelimiters("<%%>"), [
      { index: 0, open: true },
      { index: 2, open: false },
    ]);
  });
});

// ============================================================
// maskCommentSpans / findVariableOccurrences
// ============================================================

describe("maskComments", () => {
  it("blanks comments only, keeping strings whole with their quotes", () => {
    const state = createCodeScanState();
    assert.equal(maskComments('From: "a # b" # c', state), 'From: "a # b"    ');
    assert.equal(maskComments("x /* a", state), "x     ");
    assert.equal(maskComments("b */ 'y'", state), "     'y'");
  });
});

describe("maskCommentSpans", () => {
  it("keeps quoted-string contents (blanking the quotes) and blanks comments", () => {
    const line = "Log \"a $x\" 'b $y' # $z";
    assert.equal(maskCommentSpans(line, createCodeScanState()), "Log  a $x   b $y ".padEnd(line.length));
  });

  it("keeps swim-string contents across lines", () => {
    const state = createCodeScanState();
    maskCommentSpans("$t = >>", state);
    assert.equal(maskCommentSpans("hi $x", state), "hi $x");
    assert.equal(maskCommentSpans(">>;", state), "  ;");
  });
});

describe("variableName", () => {
  it("drops the sigil, and a braced name's braces", () => {
    assert.equal(variableName("$count"), "count");
    assert.equal(variableName("@my-list"), "my-list");
    assert.equal(variableName("${my var}"), "my var");
    assert.equal(variableName("%{map}"), "map");
  });
});

describe("indexVariableOccurrences", () => {
  /**
   * @param {string[]} lines
   * @param {string} sigil
   * @param {string} name
   * @returns {string[]} `line:character:w|r` per hit
   */
  const find = (lines, sigil, name) =>
    findVariableOccurrences(lines.join("\n"), sigil, name).map(
      (o) => `${o.line}:${o.character}:${o.write ? "w" : "r"}`
    );

  it("follows Inedo's name rules: dashes inside a name, not at its end, and a letter first", () => {
    assert.deepEqual(find(["set $my-var = 1;", "Log $my-var;"], "$", "my-var"), ["0:4:w", "1:4:r"]);
    // `$a-$b` is two variables with a dash between them.
    assert.deepEqual(find(["Log $a-$b;"], "$", "a"), ["0:4:r"]);
    assert.deepEqual(find(["Log $a-$b;"], "$", "b"), ["0:7:r"]);
    // A dashed function call is not a variable, nor a shorter name inside it.
    assert.deepEqual(find(["Log $f-x(1);"], "$", "f"), []);
    // A name can't start with an underscore (PowerShell's `$_` isn't one).
    assert.deepEqual(find(["Log $_;"], "$", "_"), []);
  });

  it("finds reads and writes, ignoring case", () => {
    assert.deepEqual(find(["set $x = 1;", "set $X = $x + 1;", "if $x == 2 {}"], "$", "x"), [
      "0:4:w", "1:4:w", "1:9:r", "2:3:r",
    ]);
  });

  it("counts an operation's output capture as a write", () => {
    assert.deepEqual(find(["Get-Http(Url: $u, ResponseBody => $body);", "Log $body;"], "$", "body"), ["0:34:w", "1:4:r"]);
  });

  it("treats the sigil as part of the variable's identity", () => {
    assert.deepEqual(find(["set $x = 1;", "set @x = @(1);", "set %x = %(a: 1);"], "@", "x"), ["1:4:w"]);
  });

  it("does not match a longer name, a function call, or an escaped sigil", () => {
    assert.deepEqual(find(["$xy; $x(1); `$x; a$x; $x"], "$", "x"), ["0:22:r"]);
  });

  it("counts quoted strings and swim-strings but not comments", () => {
    const lines = ["Log \"v $x\";", "Log 'v $x';", "# $x", "/* $x */", "$t = >>", "$x", ">>;"];
    assert.deepEqual(find(lines, "$", "x"), ["0:7:r", "1:7:r", "5:0:r"]);
  });

  it("inside a string, counts @ / % only within $( ... )", () => {
    assert.deepEqual(find(["Log \"a %p and $(%p.Name)\";", "Log %p;"], "%", "p"), ["0:16:r", "1:4:r"]);
  });

  it("treats @{name} / %{name} as the same variable as @name / %name", () => {
    assert.deepEqual(find(["set @list = @(1);", "foreach $i in @{list} {}"], "@", "list"), ["0:4:w", "1:14:r"]);
    assert.deepEqual(find(["Log %{cfg}.Name;"], "%", "cfg"), ["0:4:r"]);
  });

  it("finds a braced name that contains spaces", () => {
    assert.deepEqual(find(["set ${my var} = 1;", "Log ${my var};", "Log $my;"], "$", "my var"), ["0:4:w", "1:4:r"]);
  });

  it("treats ${name} as the same variable as $name", () => {
    assert.deepEqual(find(["set $host = x;", "Log ${host}/api;"], "$", "host"), ["0:4:w", "1:4:r"]);
  });

  it("marks foreach loop variables and module parameters as writes", () => {
    assert.deepEqual(find(["module M<%p> {", "  foreach %p in @list { Log %p.Name; }", "}"], "%", "p"), [
      "0:9:w", "1:10:w", "1:28:r",
    ]);
  });

  it("marks parameters in a multi-line module parameter list as writes, but not their default values", () => {
    const lines = ["module M <", "    in $path,", "    out $x = $path", "> {", "  Log $path;", "}"];
    assert.deepEqual(find(lines, "$", "path"), ["1:7:w", "2:13:r", "4:6:r"]);
    assert.deepEqual(find(lines, "$", "x"), ["2:8:w"]);
  });

  it("marks `set global` assignments as writes", () => {
    assert.deepEqual(find(["set global $x = 1;"], "$", "x"), ["0:11:w"]);
  });

  it("marks `set local` and `set global` as writes after a `;` or `{` on the same line, however spaced", () => {
    for (const line of ["x; set global $x = 1;", "if $a { set local $x = 1; }", ";  set   global	$x = 1;"]) {
      assert.deepEqual(find([line], "$", "x").map((o) => o.slice(-1)), ["w"], JSON.stringify(line));
    }
  });

  it("marks a global declaration, `global $x = ...` at a statement start, as a write", () => {
    // Inedo's grammar: <global_variable_declaration> ::= global /variable_expression/ = /literal_expression/;
    assert.deepEqual(find(["global $x = 1;"], "$", "x"), ["0:7:w"]);
    assert.deepEqual(find(["global $a = 1;", "global   $x = 2;"], "$", "x"), ["1:9:w"]);
  });

  it("does not mark `global` in the middle of a statement as a declaration", () => {
    assert.deepEqual(find(["Log-Information global $x = 1;"], "$", "x"), ["0:23:r"]);
  });

  it("does not mark a bare `$x = ...` (no `set`) as a write", () => {
    assert.deepEqual(find(["$x = 1;"], "$", "x"), ["0:0:r"]);
  });

  it("does not treat == as an assignment", () => {
    assert.deepEqual(find(["$x == 1;"], "$", "x"), ["0:0:r"]);
  });

  it("in a text template, finds tag code and $ expressions in literal output, even inside quotes", () => {
    const lines = [
      "<% foreach %p in @items { %>",
      '  { "title": "$(%p.Name)", "raw": $ToJson(%p.Id), "note": "100% %p" }',
      "<% } %>",
    ];
    // The bare "%p" in literal text is plain output, not an expression.
    assert.deepEqual(find(lines, "%", "p"), ["0:11:w", "1:16:r", "1:42:r"]);
  });

  it("says how each assignment gives the variable its value", () => {
    const text = [
      "module M<in $p, out @r = @()> {",
      "  foreach $item in @list { }",
      "  Get-Http(Url: u, ResponseBody => $body);",
      "  set $x = 1;",
      "  set global $g = 2;",
      '  Log-Information "$x";',
      "}",
    ].join("\n");
    const index = indexVariableOccurrences(text);
    /** @param {string} key */
    const how = (key) => index.get(key)?.map((o) => o.assignedBy ?? "read");
    assert.deepEqual(how("$p"), ["parameter"]);
    assert.deepEqual(how("@r"), ["parameter"]);
    assert.deepEqual(how("$item"), ["foreach"]);
    assert.deepEqual(how("$body"), ["output"]);
    assert.deepEqual(how("$x"), ["assignment", "read"]);
    assert.deepEqual(how("$g"), ["assignment"]);
  });

  it("marks the assignments that make a variable global", () => {
    const text = "global $a = 1;\nset global $b = 2;\nset local $c = 3;\nset $d = 4;";
    const index = indexVariableOccurrences(text);
    /** @param {string} key */
    const global = (key) => index.get(key)?.map((o) => o.global === true);
    assert.deepEqual(global("$a"), [true]);
    assert.deepEqual(global("$b"), [true]);
    assert.deepEqual(global("$c"), [false]);
    assert.deepEqual(global("$d"), [false]);
  });

  it("treats `set local $x = ...` as an assignment", () => {
    const index = indexVariableOccurrences("set local $x = 1;\nLog-Information \"$x\";");
    /** @param {string} key */
    const how = (key) => index.get(key)?.map((o) => o.assignedBy ?? "read");
    assert.deepEqual(how("$x"), ["assignment", "read"]);
  });

  it("indexes a very long line in time linear in its length", () => {
    // Whether a variable is assigned was once decided by `...$` regexes
    // matched against the whole line before it, so a long line took seconds
    // -- on every cursor move, for highlighting. This 480 KB one took the
    // old code about 30 s.
    const text = "set $x = 1; ".repeat(40000);
    const occurrences = assertLinearTime(() => findVariableOccurrences(text, "$", "x"));
    assert.equal(occurrences.length, 40000);
    assert.ok(occurrences.every((o) => o.write), "each one assigned");
  });
});

// ============================================================
// blankClosedGroups
// ============================================================

describe("blankClosedGroups", () => {
  /**
   * Masks `text` (from a fresh scan state) and blanks its closed groups,
   * as signature help does with the code before the cursor.
   *
   * @param {string} text
   * @returns {string}
   */
  const maskClosedGroups = (text) => {
    const state = createCodeScanState();
    return blankClosedGroups(text.split("\n").map((line) => maskNonCodeSpans(line, state)).join("\n"));
  };

  it("blanks closed groups so only still-open calls keep their '('", () => {
    const text = "$Substring($Trim($x), ";
    assert.equal(maskClosedGroups(text), "$Substring($Trim    , ");
  });

  it("blanks strings first, so a '(' inside one doesn't count", () => {
    assert.equal(maskClosedGroups('$Substring("a(b", '), "$Substring(     , ");
  });

  it("keeps line breaks and ignores a stray ')'", () => {
    assert.equal(maskClosedGroups("x)\n$F(a,\n(b)"), "x)\n$F(a,\n   ");
  });
});

describe("findOperationArgumentContext", () => {
  /**
   * The context at the end of `text`, masked as the providers mask it,
   * with `after` the text after the cursor.
   *
   * @param {string} text
   * @param {string} [after]
   */
  const at = (text, after = "") => {
    const state = createCodeScanState();
    const mask = (/** @type {string} */ part) => part.split("\n").map((line) => maskNonCodeSpans(line, state)).join("\n");
    const before = mask(text);
    return findOperationArgumentContext(before, mask(after));
  };

  it("finds the call and the typed name, after '(' or a top-level ','", () => {
    assert.deepEqual(at("Copy-Files("), { operation: "Copy-Files", namespace: null, module: false, typed: "", used: [] });
    assert.deepEqual(at("Copy-Files (\n\tFr"), { operation: "Copy-Files", namespace: null, module: false, typed: "Fr", used: [] });
    assert.deepEqual(at("ProGet::Create-Directory(Path: ${my dir}, "),
      { operation: "Create-Directory", namespace: "ProGet", module: false, typed: "", used: ["Path"] });
    assert.deepEqual(at("call Greet(name: $x, "), { operation: "Greet", namespace: null, module: true, typed: "", used: ["name"] });
  });

  it("lists the arguments given before, skipping commas in nested calls and strings", () => {
    assert.deepEqual(at('Copy-Files(From: "a,b", To: $PathCombine($a, $b), Inc')?.used, ["From", "To"]);
  });

  it("counts output captures (`Name => $x`) as given, before and after the cursor", () => {
    assert.deepEqual(at("Get-Http(ResponseBody => $body, ", " Method => $m)")?.used, ["ResponseBody", "Method"]);
  });

  it("reads dashed argument names, as a module parameter may have", () => {
    assert.deepEqual(at("call Report(output-file: $f, out-"), { operation: "Report", namespace: null, module: true, typed: "out-", used: ["output-file"] });
    assert.deepEqual(at("call Report(", "log-level: 1)")?.used, [], "the name being typed");
    assert.deepEqual(at("call Report(", " log-level: 1)")?.used, ["log-level"]);
  });

  it("lists the arguments given after the cursor, past the one being typed, up to the call's end", () => {
    assert.deepEqual(at("Copy-Files(From: $a, ", '\n\tTo: $PathCombine($b, "c, d"),\n\tInclude: @("*")\n);\nLog-Information "Overwrite: x";')?.used,
      ["From", "To", "Include"]);
    assert.deepEqual(at("Copy-Files(Fr", "om: $a, To: $b)")?.used, ["To"], "the rest of the name being typed isn't given");
    assert.deepEqual(at("Copy-Files(", "\nSet-Variable(Name: x, Value: y);")?.used, [], "an unclosed call ends at the next statement");
  });

  it("is null in a value, outside a call, or in a function or literal", () => {
    for (const text of ["Copy-Files(From: ", "Copy-Files(To: x);\nLog", "if $x { Copy-Files(To: x) }", "$Substring(",
      "set @x = @(", 'Copy-Files(Include: @("a", ', 'Copy-Files(From: "(", To: "x" # (']) {
      assert.equal(at(text), null, text);
    }
  });
});

describe("parseModuleParameters", () => {
  /**
   * @param {string} text
   * @returns {import("../../src/scanner.js").ModuleParameter[]}
   */
  const parse = (text) => {
    const state = createCodeScanState();
    return parseModuleParameters(text.split("\n").map((line) => maskNonCodeSpans(line, state)).join("\n"));
  };

  it("reads directions, sigils and defaults, over several lines", () => {
    assert.deepEqual(parse("module Report <\n  in $path,\n  in @tags = @(),\n  out $result\n> {"), [
      { name: "path", sigil: "$", direction: "in", optional: false },
      { name: "tags", sigil: "@", direction: "in", optional: true },
      { name: "result", sigil: "$", direction: "out", optional: true },
    ]);
  });

  it("ignores a > or , in a default string, and reads braced names", () => {
    assert.deepEqual(parse('module M<$a = "x>y, z", %{my map}> {').map((p) => p.name), ["a", "my map"]);
    assert.deepEqual(parse("module M {"), []);
  });

  it("keeps the commas of a default value inside it", () => {
    assert.deepEqual(parse("module M<in @tags = @($a, $b), in %m = %(k: $Coalesce($x, $y)), $x> {").map((p) => [p.name, p.optional]),
      [["tags", true], ["m", true], ["x", false]]);
  });
});

// ============================================================
// findTopLevelCommas
// ============================================================

describe("findTopLevelCommas", () => {
  const anyBracket = { openers: "([{", closers: ")]}", clamp: true };
  const callArguments = { openers: "([", closers: ")]", clamp: false };
  /**
   * Every `(` of `text` with its commas and whether it closes at its top level.
   *
   * @param {string} text
   * @param {import("../../src/scanner.js").NestingRule} rule
   * @returns {[number, number, number[], boolean][]}
   */
  const all = (text, rule) => {
    const opens = [...text.matchAll(/\(/g)].map((m) => /** @type {number} */ (m.index));
    const found = findTopLevelCommas(text, opens, rule);
    assert.ok(found);
    return [...found].map(([open, call]) => [open, call.close, call.commas, call.closesAtTop]);
  };

  it("finds each call's own commas, not its nested calls'", () => {
    assert.deepEqual(all("f(a, g(b, c), [d, e], {x, y})", anyBracket), [
      [1, 28, [3, 12, 20], true],
      [6, 11, [8], true],
    ]);
  });

  it("leaves out a `(` without a matching `)`", () => {
    assert.deepEqual(all("f(a, g(b, c)", anyBracket), [[6, 11, [8], true]]);
  });

  it("clamped, a stray closer leaves the depth at 0; unclamped, no comma after it counts", () => {
    assert.deepEqual(all("f(a ], b)", anyBracket), [[1, 8, [5], true]]);
    assert.deepEqual(all("f(a ], b)", callArguments), [[1, 8, [], false]]);
  });

  it("clamped, closes off its top level when a bracket inside is still open", () => {
    assert.deepEqual(all("f(a, [b)", anyBracket), [[1, 7, [3], false]]);
  });

  it("unclamped, doesn't nest braces, so a comma inside them is top-level", () => {
    assert.deepEqual(all("f({a, b})", callArguments), [[1, 8, [4], true]]);
  });

  it("returns an empty map for no requested opens, without scanning", () => {
    const found = findTopLevelCommas("f(a, b)", [], anyBracket);
    assert.ok(found);
    assert.equal(found.size, 0);
  });

  it("gives up on text where the commas would count for many calls at once", () => {
    const k = 3000;
    const text = "%(".repeat(k) + "]".repeat(k) + ",".repeat(k) + ")".repeat(k);
    const opens = [...text.matchAll(/\(/g)].map((m) => /** @type {number} */ (m.index));
    assert.equal(findTopLevelCommas(text, opens, anyBracket), null);
  });
});

// ============================================================
// namespaceBefore / isStatementStart
// ============================================================

describe("namespaceBefore", () => {
  it("returns the namespace right before an index, or undefined", () => {
    const text = "x; DotNet::Build";
    assert.equal(namespaceBefore(text, text.indexOf("Build")), "DotNet");
    assert.equal(namespaceBefore(text, text.indexOf("DotNet")), undefined);
    assert.equal(namespaceBefore("::Build", 2), undefined, "no name before the ::");
    assert.equal(namespaceBefore("9ab::B", 5), "ab", "a name starts with a letter");
    assert.equal(namespaceBefore("a:b", 2), undefined, "one colon isn't a namespace");
  });
});

describe("isStatementStart", () => {
  it("is true at the start, or after `;`, `}` or a block's `{`, and whitespace", () => {
    for (const before of ["", "  ", "a; ", "}", "if $x {\t", "\n"]) {
      assert.equal(isStatementStart(before + "Op", before.length), true, JSON.stringify(before));
    }
  });

  it("is false after other text or a braced variable's `{`", () => {
    for (const before of ["Log ", "${", "@{ ", "%{", "x = "]) {
      assert.equal(isStatementStart(before + "Op", before.length), false, JSON.stringify(before));
    }
  });

  it("is false after a braced variable's closing `}`", () => {
    for (const before of ["Log ${x} ", "@{a-b}", "x %{y} "]) {
      assert.equal(isStatementStart(before + "Op", before.length), false, JSON.stringify(before));
    }
  });

  it("is true after a block's closing `}`", () => {
    for (const before of ["if $x { } ", "}"]) {
      assert.equal(isStatementStart(before + "Op", before.length), true, JSON.stringify(before));
    }
  });
});

// ============================================================
// findExecutionDirectives
// ============================================================

describe("findExecutionDirectives", () => {
  /**
   * The `with` headers and `await` statements of `text`, masked as the
   * diagnostics mask it, each directive as `name=value@nameStart`.
   *
   * @param {string} text
   * @returns {{ withs: string[][], awaits: string[] }}
   */
  function find(text) {
    const state = createCodeScanState();
    const masked = text.split("\n").map((line) => maskNonCodeSpans(line, state)).join("\n");
    const { withs, awaits } = findExecutionDirectives(masked, text);
    return {
      withs: withs.map((w) => w.directives.map((d) => `${d.name}${d.value === undefined ? "" : `=${d.value}`}@${d.nameStart}`)),
      awaits: awaits.map((a) => `${a.token ?? ""}@${a.tokenStart}`),
    };
  }

  it("reads each directive of a header, with its value and where its name is", () => {
    assert.deepEqual(find("with retry=3, timeout = 30,executionPolicy=onChange {\n}").withs, [
      ["retry=3@5", "timeout=30@14", "executionPolicy=onChange@27"],
    ]);
    assert.deepEqual(find("with isolation, lock=!db, async {\n}").withs, [["isolation@5", "lock=!db@16", "async@26"]]);
  });

  it("reads a header over several lines, and a value from the unmasked text", () => {
    assert.deepEqual(find('with retry=3,\n     credentials="a,b" {\n}').withs, [["retry=3@5", 'credentials="a,b"@19']]);
    assert.deepEqual(find("with retry= {\n}").withs, [["retry=@5"]], "an empty value");
  });

  it("keeps a braced variable in a value from being read as the block opener", () => {
    assert.deepEqual(find("with async=${token}, timeout=30 {\n}").withs, [["async=${token}@5", "timeout=30@21"]]);
  });

  it("drops a comment at the end of a value, but keeps a `#` inside a string", () => {
    assert.deepEqual(find("with retry=3 # retry failures\n{\n}").withs, [["retry=3@5"]]);
    assert.deepEqual(find("with retry=3 // note\n{\n}").withs, [["retry=3@5"]]);
    assert.deepEqual(find('with note="a # b" {\n}').withs, [['note="a # b"@5']]);
  });

  it("reads `await` with or without a token", () => {
    assert.deepEqual(find("await build;\nawait;\n  await  other ;").awaits, ["build@6", "@18", "other@29"]);
  });

  it("finds only statements: not in strings, comments or another statement's text", () => {
    const text = [
      "# with retry=3 {",
      'set $s = "with retry=3 { await x;";',
      "Log-Information done with that;",
      "Log-Information await this;",
      "set $with = 1;",
      "Do-with x { }",
    ].join("\n");
    assert.deepEqual(find(text), { withs: [], awaits: [] });
  });

  it("finds a statement after `;`, `{` or `}`, and leaves out a `with` without its block", () => {
    assert.deepEqual(find("if $x { with retry=1 { } }; with async=a { }").withs, [["retry=1@13"], ["async=a@33"]]);
    assert.deepEqual(find("with retry=3;\nwith lock\n}").withs, []);
    assert.deepEqual(find("with retry=3").withs, [], "the end of the text");
  });

  it("takes time in proportion to the text's length", () => {
    const k = 20000;
    const headers = assertLinearTime(() => find("with retry=3 { }\n".repeat(k)), "many headers");
    assert.equal(headers.withs.length, k);
    const long = assertLinearTime(() => find(`with ${"retry=3, ".repeat(k)}isolation {\n}`), "a long header");
    assert.equal(long.withs[0].length, k + 1);
    assert.deepEqual(assertLinearTime(() => find("with ".repeat(k)), "headers without a block").withs, []);
    // Whether a `}` closes a block or a braced variable (`${x}`) is decided
    // without walking back to its `{`.
    assert.equal(assertLinearTime(() => find(`a{${"}with ".repeat(k)}`), "after many `}`").withs.length, 0);
    assert.equal(assertLinearTime(() => find(`${"{".repeat(k)}${"}await x;".repeat(k)}`), "after nested `}`").awaits.length, k);
  });
});
