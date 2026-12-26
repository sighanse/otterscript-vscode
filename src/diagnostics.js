// @ts-check
/**
 * @fileoverview Diagnostics engine for OtterScript documents.
 *
 * {@link updateDiagnostics} performs a full analysis pass and writes the
 * diagnostics to a provided VS Code DiagnosticCollection. Per line: missing
 * `$`, symbol balance, unknown functions, operations and namespaces, `if`
 * condition operators, `for` loops, and (in a text template) the `<% %>` tag
 * checks. Over the whole masked document afterwards: duplicate map keys and
 * modules, module calls, argument counts and names, `with` directives and `await` tokens,
 * and the Adaptive Card checks (adaptivecard.js). {@link DIAGNOSTIC_CODES}
 * lists every code emitted.
 */

const vscode = require("vscode");
const {
  closestMatch,
  createDiagnostic,
  isReadOnlyView,
  log,
  lookupOwn,
  NON_VARIABLE_IDENTIFIERS,
} = require("./helpers");
const {
  EXECUTION_DIRECTIVES,
  FUNCTION_TABLES,
  isDocumentedName,
  NAMESPACES,
  keywordDocs,
  lookupOperation,
  operationArguments,
  operationDocs,
  operationVariants,
} = require("./language-data");
const { isBuiltInPrefix } = require("./namespaces");
const {
  ARGUMENT_NAME_REGEX,
  createCodeScanState,
  createTemplateScanState,
  documentUsesTemplateTags,
  blankBracedVariables,
  findExecutionDirectives,
  findTopLevelCommas,
  FUNCTION_CALL_REGEX,
  isStatementStart,
  maskCommentSpans,
  maskNonCodeSpans,
  maskOutsideTemplateTags,
  maskTemplateStrings,
  mayUseTemplateTags,
  MODULE_DECLARATION_REGEX,
  namespaceBefore,
  splitSignatureParameters,
  variableName,
} = require("./scanner");
const { findAdaptiveCardDiagnostics } = require("./adaptivecard");
const { findTemplateJsonProblem } = require("./json-check");
const { callsOtherModules, createModuleLookup, getVariableIndex, listModuleNames } = require("./document-index");

/**
 * The kind of function each call sigil calls, for messages and the
 * `unknown-<kind>-function` diagnostic codes (the tables are FUNCTION_TABLES).
 * @type {Readonly<Record<"$" | "@" | "%", string>>}
 */
const FUNCTION_KINDS = Object.freeze({ "$": "scalar", "@": "vector", "%": "map" });

/** Namespaces, lower-cased: Inedo resolves them case-insensitively. */
const LOWER_NAMESPACES = new Set([...NAMESPACES].map((n) => n.toLowerCase()));

/**
 * @param {string} prefix - What stands before an operation's `::`
 * @returns {boolean} Whether it's a namespace, or names the built-ins
 */
const isKnownPrefix = (prefix) => isBuiltInPrefix(prefix) || LOWER_NAMESPACES.has(prefix.toLowerCase());

/**
 * The namespaces whose operations are documented, lower-cased; the
 * built-ins, which have none, are too. A dashed name behind any other known namespace
 * (`Kubernetes::Ensure-Thing`) isn't flagged as an unknown operation: its
 * extension's operations simply aren't documented.
 */
const DOCUMENTED_OPERATION_NAMESPACES = new Set([...Object.values(operationDocs), ...Object.values(operationVariants).flat()]
  .flatMap((doc) => doc.namespace?.toLowerCase() ?? []));

// ============================================================
// DIAGNOSTIC CHECKS
// ============================================================

/**
 * Checks for missing '$' before variable names in if conditions.
 *
 * Only the first operand after `if` (and any opening parens) is checked, and
 * only when it is directly followed by a comparison operator -- e.g.
 * `if count == 5` or `if (count > 5)`.
 *
 * @param {string} line - The line, already masked by {@link maskNonCodeSpans}
 *   (so identifiers inside strings/comments are not seen)
 * @param {number} lineIndex - The line number (0-indexed)
 * @param {ReadonlySet<string>} nonVariableIdentifiers - Set of literals (true, false, null)
 * @returns {vscode.Diagnostic | null} - Diagnostic if missing '$' found, null otherwise
 */
function checkMissingDollar(line, lineIndex, nonVariableIdentifiers) {
  const match = line.match(/^(\s*if\s*(?:\(\s*)*)([a-zA-Z][a-zA-Z0-9_]*)\s*(?:==?|!=|<=?|>=?)/i);

  if (!match) return null;

  const [, before, varName] = match;

  // -- Skip known literals that don't need '$' (true, false, null)
  if (nonVariableIdentifiers.has(varName.toLowerCase())) {
    return null;
  }

  // Not searched for: in `if i == 1` that would find the keyword's `i`.
  const varNameIndex = before.length;
  return lineDiagnostic(
    lineIndex, varNameIndex, varNameIndex + varName.length,
    `Missing '$' before variable: ${varName}. Use $${varName}`,
    vscode.DiagnosticSeverity.Error,
    "missing-dollar"
  );
}

/**
 * How the duplicate-key and argument-count checks count nesting inside a
 * call or map: every bracket kind, and a stray closer doesn't go below 0.
 * @type {import("./scanner").NestingRule}
 */
const ANY_BRACKET_NESTING = { openers: "([{", closers: ")]}", clamp: true };

/**
 * How operation arguments are split: only `(` and `[` nest (a `{` is
 * literal in an argument), and a stray closer goes below 0.
 * @type {import("./scanner").NestingRule}
 */
const OPERATION_ARGUMENT_NESTING = { openers: "([", closers: ")]", clamp: false };

/**
 * Finds duplicate keys inside map expressions and returns diagnostics, given
 * text that has ALREADY been masked by {@link maskNonCodeSpans}.
 *
 * This performs a best-effort scan of `%(... )` blocks and warns when the
 * same key appears more than once at the top level of a map. `updateDiagnostics`
 * masks every line during its own scan and passes that masked copy straight in,
 * so strings, comments, and swim-strings are ignored identically to every other
 * feature. A raw-text caller must run `maskNonCodeSpans` line by line first
 * (see `createCodeScanState`).
 *
 * @param {vscode.TextDocument} document - Document to analyze; used only for
 *   `positionAt()` offset-to-position conversion, not for its text.
 * @param {string} maskedText - Document text already run through
 *   `maskNonCodeSpans`, with strings, comments, and swim-strings blanked out
 *   and line length/offsets preserved (so `document.positionAt()` stays valid).
 * @returns {vscode.Diagnostic[]} Duplicate-key diagnostics
 */
function findDuplicateMapKeyDiagnosticsFromMasked(document, maskedText) {
  /** @type {vscode.Diagnostic[]} */
  const issues = [];

  // Every `%(` gets its own entries -- also a map nested inside another map,
  // whose keys aren't the outer map's (they aren't at its top level).
  /** @type {number[]} */
  const opens = [];
  for (let i = 1; i < maskedText.length; i++) {
    if (maskedText[i] === "(" && maskedText[i - 1] === "%") opens.push(i);
  }
  // Null only for text malformed enough to make the check quadratic: skip it.
  const maps = findTopLevelCommas(maskedText, opens, ANY_BRACKET_NESTING);
  if (!maps) return issues;

  for (const open of opens) {
    const map = maps.get(open);
    if (!map) continue; // unclosed
    const seenKeys = new Set();
    let segmentStart = open + 1;
    // Each entry ends at a top-level `,`, the last one at the `)` when the
    // brackets inside the map are closed by then.
    for (const end of map.closesAtTop ? [...map.commas, map.close] : map.commas) {
      const keyMatch = maskedText.slice(segmentStart, end).match(/^\s*([A-Za-z_][A-Za-z0-9_-]*)\s*:/);
      if (keyMatch) {
        const key = keyMatch[1];
        const keyStart = segmentStart + keyMatch[0].indexOf(key);

        if (seenKeys.has(key)) {
          issues.push(offsetDiagnostic(
            document, keyStart, keyStart + key.length,
            `Duplicate key '${key}' in map expression.`,
            vscode.DiagnosticSeverity.Warning,
            "duplicate-map-key"
          ));
        } else {
          seenKeys.add(key);
        }
      }
      segmentStart = end + 1;
    }
  }

  return issues;
}

/**
 * Whether `text[start, end)` -- an argument list or one argument, blank once
 * masked -- holds anything but whitespace and comments. Masking blanks string
 * literals, so `$F("x")` looks like `$F()` in the masked text.
 *
 * @param {string} text - The unmasked text
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function hasArgumentText(text, start, end) {
  const state = createCodeScanState();
  return text.slice(start, end).split("\n").some((line) => maskCommentSpans(line, state).trim() !== "");
}

/**
 * How many arguments a `$Name(...)` / `@Name(...)` / `%Name(...)` doc
 * signature takes: `min` counts the parameters not written `[optional]`,
 * `max` all of them (Infinity after a `...` tail). Null when the signature
 * isn't a parenthesized call (a bare property like `$ExecutionId`).
 *
 * @param {string} signature - e.g. `"$Substring(Text, Offset, [Length])"`
 * @returns {{ min: number, max: number } | null}
 */
function parseArity(signature) {
  if (!/^[$@%][A-Za-z]\w*\([\s\S]*\)$/.test(signature)) return null;
  // The same split signature help uses: a comma inside a nested bracket
  // doesn't end a parameter.
  const parts = splitSignatureParameters(signature);
  const vararg = parts.includes("...");
  const params = parts.filter((p) => p !== "...");
  return {
    min: params.filter((p) => !p.startsWith("[")).length,
    max: vararg ? Infinity : params.length,
  };
}

/**
 * The signature fields the argument-count checks read from a docs entry.
 * @typedef {{ signature?: string, overloads?: { product: string, signature: string }[] }} FunctionSignatures
 */

/**
 * The argument range any documented form of a function accepts: its
 * `signature` and its other products' `overloads` (e.g. BuildMaster's
 * three-argument `$PackageProperty` next to ProGet's two-argument one) --
 * the fewest any form requires to the most any form takes, so a call is
 * never flagged for using a form that is valid somewhere. Null when a form
 * isn't a parenthesized call.
 *
 * @param {FunctionSignatures} doc
 * @returns {{ min: number, max: number } | null}
 */
function arityOf(doc) {
  let min = Infinity;
  let max = 0;
  for (const signature of [doc.signature, ...(doc.overloads ?? []).map((o) => o.signature)]) {
    if (!signature) continue;
    const arity = parseArity(signature);
    if (!arity) return null;
    min = Math.min(min, arity.min);
    max = Math.max(max, arity.max);
  }
  return min === Infinity ? null : { min, max };
}

/**
 * Finds calls to known functions with more arguments than any documented
 * form takes (`too-many-arguments`) or fewer than every form requires
 * (`too-few-arguments`), given text already masked by
 * {@link maskNonCodeSpans} (and, for template-aware documents,
 * {@link maskOutsideTemplateTags}).
 *
 * @param {vscode.TextDocument} document - Used only for `positionAt()`.
 * @param {string} maskedText - Full document text, already masked.
 * @param {string} [text] - The same text unmasked (default: the document's);
 *   masking blanks a string argument, so `$F("x")` would look empty
 * @returns {vscode.Diagnostic[]}
 */
function findArgumentCountDiagnosticsFromMasked(document, maskedText, text = document.getText()) {
  /** @type {vscode.Diagnostic[]} */
  const issues = [];

  // The calls of functions with a known arity, then all their top-level
  // commas in one pass (null only for text malformed enough to make that
  // quadratic: skip the check).
  const calls = [];
  for (const match of maskedText.matchAll(FUNCTION_CALL_REGEX)) {
    const [whole, sigil, name] = match;
    const doc = lookupOwn(FUNCTION_TABLES[/** @type {"$" | "@" | "%"} */ (sigil)], name);
    const arity = doc && arityOf(doc);
    if (arity) calls.push({ match, sigil, name, arity, open: /** @type {number} */ (match.index) + whole.length - 1 });
  }
  const found = findTopLevelCommas(maskedText, calls.map((call) => call.open), ANY_BRACKET_NESTING);
  if (!found) return issues;

  for (const { match, sigil, name, arity, open } of calls) {
    const call = found.get(open);
    if (!call) continue; // unclosed

    // Blank once masked: no argument, or one string (masking blanks it).
    // `\S` stops at the first character that isn't blank, so a nested
    // call's text isn't read again for each call around it.
    const argCount = /\S/.test(maskedText.slice(open + 1, call.close))
      ? call.commas.length + 1
      : hasArgumentText(text, open + 1, call.close) ? 1 : 0;
    /**
     * @param {number} n
     * @returns {string} `n argument(s)`
     */
    const args = (n) => `${n} argument${n === 1 ? "" : "s"}`;
    let message;
    let code;
    if (argCount > arity.max) {
      message = `'${sigil}${name}' takes at most ${args(arity.max)}, got ${argCount}.`;
      code = "too-many-arguments";
    } else if (argCount < arity.min) {
      message = `'${sigil}${name}' needs at least ${args(arity.min)}, got ${argCount}.`;
      code = "too-few-arguments";
    } else {
      continue;
    }

    const nameStart = /** @type {number} */ (match.index) + 1;
    issues.push(offsetDiagnostic(document, nameStart, nameStart + name.length, message, vscode.DiagnosticSeverity.Warning, code));
  }
  return issues;
}

/**
 * Functions that read a variable whose name is only known when the script
 * runs (`$GetVariableValue("x")`, `$Eval("$x")`): any variable the file
 * assigns may be the one read.
 */
const VARIABLE_READER_FUNCTION_REGEX = /[$@%](?:GetVariableValue|IsVariableDefined|Eval)\s*\(/i;

/**
 * Operations that run other code which may read the script's variables
 * without naming them in the script: a template (`Apply-Template`), an
 * OtterScript text or raft script, or a script asset whose input variables
 * come from the script (`PSCall`, `SHCall`, ...), and `Exec` importing the
 * variables into the process's environment. From Inedo's reference.
 */
const VARIABLE_READER_OPERATION_REGEX =
  /(?<![\w-])(?:Apply-Template|BATCall|OSCall|OSExec|PSCall|PSEnsure|PSVerify|PYCall|PYEnsure|PYExec|PYVerify|SHCall|SHEnsure2|SHExec|SHVerify2)(?![\w-])|\bImportVariables\s*:/i;

/** A `call` of a raft's module (`call MyRaft::Shared`), declared in another script. */
const RAFT_MODULE_CALL_REGEX = /\bcall\s+[A-Za-z][\w-]*::/i;

/**
 * Whether code the file doesn't contain may read its variables, so that a
 * variable the file never reads may still be used: the file reads variables
 * by name, runs other code that can read them, or calls a module declared
 * elsewhere (a module may read its caller's variables).
 *
 * @param {vscode.TextDocument} document
 * @param {string} text - `document.getText()`
 * @returns {boolean}
 */
function variablesReadElsewhere(document, text) {
  if (VARIABLE_READER_FUNCTION_REGEX.test(text) || VARIABLE_READER_OPERATION_REGEX.test(text)) return true;
  if (RAFT_MODULE_CALL_REGEX.test(text)) return true;
  return callsOtherModules(document);
}

/**
 * Flags each assignment of a variable the file never reads (`unused-variable`),
 * as a faded Hint. The whole file is one scope, as in the variable index, and
 * a read anywhere counts, also in a string or a template's literal output.
 * Left out: global variables, which other scripts can read; module
 * parameters and what's assigned to them (an `out` parameter is read by the
 * caller); `foreach` loop variables; runtime variables the product documents;
 * and every variable of a file whose variables other code may read
 * ({@link variablesReadElsewhere}). No quick fix: removing the assignment
 * would also remove a function call in its value.
 *
 * @param {vscode.TextDocument} document
 * @param {string} text - `document.getText()`
 * @returns {vscode.Diagnostic[]}
 */
function findUnusedVariableDiagnostics(document, text) {
  /** @type {vscode.Diagnostic[]} */
  const issues = [];
  const index = getVariableIndex(document);
  if (index.size === 0 || variablesReadElsewhere(document, text)) return issues;

  for (const [key, occurrences] of index) {
    if (occurrences.some((o) => !o.write || o.global || o.assignedBy === "parameter" || o.assignedBy === "foreach")) continue;
    /**
     * The occurrence as written: `$x`, `${my var}`.
     *
     * @param {import("./scanner").VariableOccurrence} occurrence
     * @returns {string}
     */
    const written = ({ line, character, length }) => document.lineAt(line).text.slice(character, character + length);
    if (isDocumentedName(key[0], variableName(written(occurrences[0])))) continue;
    for (const occurrence of occurrences) {
      const { line, character, length } = occurrence;
      const diagnostic = lineDiagnostic(
        line, character, character + length,
        `'${written(occurrence)}' is assigned but never read.`,
        vscode.DiagnosticSeverity.Hint,
        "unused-variable"
      );
      diagnostic.tags = [vscode.DiagnosticTag.Unnecessary];
      issues.push(diagnostic);
    }
  }
  return issues;
}

/**
 * Flags every `module` declaration whose name an earlier one in the file
 * already has (names compared case-insensitively, as Inedo resolves them):
 * a `call` can reach only one of them.
 *
 * @param {vscode.TextDocument} document
 * @param {string[]} maskedLines - The document's lines, masked
 * @returns {vscode.Diagnostic[]}
 */
function findDuplicateModuleDiagnostics(document, maskedLines) {
  /** @type {Map<string, vscode.Range>} */
  const firsts = new Map();
  /** @type {vscode.Diagnostic[]} */
  const issues = [];
  maskedLines.forEach((line, lineIndex) => {
    const match = MODULE_DECLARATION_REGEX.exec(line);
    if (!match) return;
    const name = match[1];
    const character = match.index + match[0].length - name.length;
    const range = new vscode.Range(lineIndex, character, lineIndex, character + name.length);
    const first = firsts.get(name.toLowerCase());
    if (!first) {
      firsts.set(name.toLowerCase(), range);
      return;
    }
    const diagnostic = lineDiagnostic(
      lineIndex, character, character + name.length,
      `A module named '${name}' is already declared in this file.`,
      vscode.DiagnosticSeverity.Warning,
      "duplicate-module"
    );
    diagnostic.relatedInformation = [
      new vscode.DiagnosticRelatedInformation(new vscode.Location(document.uri, first), "First declared here"),
    ];
    issues.push(diagnostic);
  });
  return issues;
}

// ============================================================
// EXECUTION DIRECTIVES AND AWAIT
// ============================================================

/**
 * Whether `value` fits a directive that takes `kind`. Only the grammar's own
 * values are checked: a number for `retry` and `timeout`, `always` or
 * `onChange` for `executionPolicy` (ignoring case). A variable or
 * expression (`$n`) may hold anything, so it fits; tokens and credential
 * names aren't checked.
 *
 * @param {import("./language-data").ExecutionDirectiveDoc} directive
 * @param {string} value - Not empty
 * @returns {boolean}
 */
function fitsDirective(directive, value) {
  if (value.startsWith("$")) return true;
  if (directive.value === "integer") return /^(?:\d+|(["'])\d+\1)$/.test(value);
  if (directive.values) return directive.values.some((v) => v.toLowerCase() === value.toLowerCase());
  return true;
}

/**
 * The `with` directive and `await` checks:
 * - `unknown-with-directive`: a name that isn't one of the grammar's
 *   directives (`retyr=3`)
 * - `invalid-with-directive-value`: a value the directive doesn't take
 *   (`executionPolicy=sometimes`, `retry=many`), a missing one (`retry`
 *   alone), or one on `isolation`, which takes none
 * - `unknown-await-token` (a hint): `await name;` when no `with async=name`
 *   in the file starts that token. A hint: a module this file calls might
 *   start it. Not checked when a token is a variable.
 *
 * @param {vscode.TextDocument} document
 * @param {string} maskedText - The document with strings and comments
 *   blanked, offsets unchanged
 * @param {string} text - The document's text
 * @returns {vscode.Diagnostic[]}
 */
function findExecutionDirectiveDiagnostics(document, maskedText, text) {
  /** @type {vscode.Diagnostic[]} */
  const issues = [];
  /**
   * @param {number} start
   * @param {number} end
   * @param {string} message
   * @param {vscode.DiagnosticSeverity} severity
   * @param {string} code
   */
  const report = (start, end, message, severity, code) => {
    issues.push(offsetDiagnostic(document, start, end, message, severity, code));
  };

  const { withs, awaits } = findExecutionDirectives(maskedText, text);
  /** @type {Set<string>} */
  const asyncTokens = new Set();
  let variableToken = false;
  for (const { directives } of withs) {
    for (const { name, nameStart, value, valueStart, valueEnd } of directives) {
      const directive = EXECUTION_DIRECTIVES.get(name.toLowerCase());
      if (!directive) {
        report(nameStart, nameStart + name.length,
          `Unknown execution directive '${name}': a 'with' block takes ${[...EXECUTION_DIRECTIVES.values()].map((d) => d.name).join(", ")}.`,
          vscode.DiagnosticSeverity.Warning, "unknown-with-directive");
        continue;
      }
      if (directive.name === "async" && value) {
        if (value.startsWith("$")) variableToken = true;
        else asyncTokens.add(value.toLowerCase());
      }
      if (directive.value === null) {
        if (value !== undefined) {
          report(nameStart, valueEnd, `'${directive.name}' takes no value.`, vscode.DiagnosticSeverity.Warning, "invalid-with-directive-value");
        }
      } else if (!value) {
        if (directive.valueRequired) {
          report(nameStart, nameStart + name.length, `'${directive.name}' needs a value: ${directive.signature}.`,
            vscode.DiagnosticSeverity.Warning, "invalid-with-directive-value");
        }
      } else if (!fitsDirective(directive, value)) {
        report(valueStart, valueEnd, `'${value}' isn't a value '${directive.name}' takes: ${directive.signature}.`,
          vscode.DiagnosticSeverity.Warning, "invalid-with-directive-value");
      }
    }
  }

  if (!variableToken) {
    for (const { token, tokenStart } of awaits) {
      if (!token || asyncTokens.has(token.toLowerCase())) continue;
      report(tokenStart, tokenStart + token.length,
        `No 'with async=${token}' block in this file: 'await ${token};' waits only for the blocks with that token.`,
        vscode.DiagnosticSeverity.Hint, "unknown-await-token");
    }
  }
  return issues;
}

/**
 * An operation call with parentheses: optional namespace (group 1), name
 * (group 2), then `(`. Not a function (`$F(`), a dashed variable or a
 * `call Module(` (checked by the caller).
 */
const OPERATION_CALL_REGEX = /(?<![$@%\w:-])(?:([A-Za-z][A-Za-z0-9]*)::)?([A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*)\s*\(/g;

/**
 * The top-level arguments of the call whose `(` is at `open`: the named
 * ones (`Name:`, or an output capture `Name => $x`), with where each name
 * starts, and whether any is positional. Null when the `)` is missing.
 *
 * @param {string} maskedText - Masked by {@link maskNonCodeSpans}
 * @param {string} text - The same text unmasked
 * @param {number} open - Index of the `(`
 * @param {Map<number, import("./scanner").TopLevelCommas> | null} [calls] -
 *   The top-level commas of this and other calls, from one
 *   `findTopLevelCommas` pass over `maskedText` with
 *   {@link OPERATION_ARGUMENT_NESTING}; found for this call alone by default
 * @returns {{ close: number, named: { name: string, start: number }[], positional: boolean } | null}
 */
function parseCallArguments(maskedText, text, open, calls = findTopLevelCommas(maskedText, [open], OPERATION_ARGUMENT_NESTING)) {
  const call = calls?.get(open);
  if (!call) return null;
  /** @type {{ name: string, start: number }[]} */
  const named = [];
  let positional = false;
  let segmentStart = open + 1;
  for (const end of [...call.commas, call.close]) {
    const segment = maskedText.slice(segmentStart, end);
    const argument = ARGUMENT_NAME_REGEX.exec(segment);
    if (argument) named.push({ name: argument[2], start: segmentStart + argument[1].length });
    // Text left after masking is code, so only a blank argument needs the
    // unmasked text (a string argument): reading every argument's text made
    // nested calls quadratic.
    else if (/\S/.test(segment) || hasArgumentText(text, segmentStart, end)) positional = true;
    segmentStart = end + 1;
  }
  return { close: call.close, named, positional };
}

/**
 * What's wrong with a call's argument names, by the arguments the operation
 * is documented with (see `operationArguments`) or the module declares: the
 * named arguments that look like a
 * typo of a documented one (`Fomr:` for `From:`) -- only those, as an
 * operation may accept aliases the reference doesn't list -- and the
 * required arguments left out. A misspelt argument counts as its suggestion,
 * so it isn't reported missing as well; with a positional argument nothing is
 * missing, since which argument it fills isn't documented. Null for an
 * operation without documented arguments.
 *
 * @param {string} name
 * @param {string | null} namespace
 * @param {{ named: { name: string, start: number }[], positional: boolean }} call - From {@link parseCallArguments}
 * @param {{ name: string, required: boolean }[] | null} [params] - A module's
 *   parameters (default: the operation's documented arguments)
 * @returns {{ typos: { name: string, start: number, suggestion: string }[], missing: string[] } | null}
 */
function findArgumentProblems(name, namespace, call, params = operationArguments(name, namespace)) {
  if (!params) return null;
  const known = params.map((p) => p.name);
  const lowerKnown = new Set(known.map((n) => n.toLowerCase()));
  const given = new Set(call.named.map((a) => a.name.toLowerCase()));
  /** @type {{ name: string, start: number, suggestion: string }[]} */
  const typos = [];
  for (const argument of call.named) {
    if (lowerKnown.has(argument.name.toLowerCase())) continue;
    const suggestion = closestMatch(argument.name, known);
    if (!suggestion) continue;
    typos.push({ ...argument, suggestion });
    given.add(suggestion.toLowerCase());
  }
  const missing = call.positional ? [] : params.filter((p) => p.required && !given.has(p.name.toLowerCase())).map((p) => p.name);
  return { typos, missing };
}

/**
 * Flags, as hints, operation calls that leave out a required argument
 * (`Copy-Files(From: $x)` without `To:`) or give one that looks misspelt
 * (`Fomr:`): an operation may accept names the reference doesn't list
 * (aliases), so these are nudges, not errors. See {@link findArgumentProblems}.
 * Operations without parentheses aren't checked.
 *
 * @param {vscode.TextDocument} document - Used only for `positionAt()`.
 * @param {string} maskedText - Full document text, already masked.
 * @param {string} [text] - The same text unmasked (default: the document's)
 * @returns {vscode.Diagnostic[]}
 */
function findOperationArgumentDiagnosticsFromMasked(document, maskedText, text = document.getText()) {
  /** @type {vscode.Diagnostic[]} */
  const issues = [];
  /**
   * @param {number} start
   * @param {number} length
   * @param {string} message
   * @param {string} code
   */
  const hint = (start, length, message, code) => {
    issues.push(offsetDiagnostic(document, start, start + length, message, vscode.DiagnosticSeverity.Hint, code));
  };

  const operations = [];
  for (const match of maskedText.matchAll(OPERATION_CALL_REGEX)) {
    const [, namespace, name] = match;
    if (!lookupOperation(name)) continue;
    // A module call, also one in another raft (`call Jira::Create-Issue`,
    // where `Jira::` names the raft): `call` comes before the whole match.
    const callStart = /** @type {number} */ (match.index);
    if (/\bcall\s+$/i.test(maskedText.slice(Math.max(0, callStart - 20), callStart))) continue;
    // The name, past any `Namespace::`: where the missing-argument hint goes.
    const start = callStart + (namespace ? namespace.length + 2 : 0);
    operations.push({ namespace, name, start, open: callStart + match[0].length - 1 });
  }
  // All the calls' top-level commas in one pass (null only for text
  // malformed enough to make that quadratic: skip the check).
  const calls = findTopLevelCommas(maskedText, operations.map((operation) => operation.open), OPERATION_ARGUMENT_NESTING);
  if (!calls) return issues;

  for (const { namespace, name, start, open } of operations) {
    const call = parseCallArguments(maskedText, text, open, calls);
    const problems = call && findArgumentProblems(name, namespace ?? null, call);
    if (!problems) continue;
    for (const typo of problems.typos) {
      hint(typo.start, typo.name.length,
        `'${typo.name}' isn't a documented argument of '${name}'. Did you mean '${typo.suggestion}'?`, "unknown-argument");
    }
    const { missing } = problems;
    if (missing.length) {
      hint(start, name.length,
        missingArgumentMessage(`'${name}'`, missing),
        "missing-required-argument");
    }
  }
  return issues;
}

/**
 * How a missing required argument is reported, for an operation and a module.
 *
 * @param {string} callee - As the message shows it
 * @param {string[]} missing
 * @returns {string}
 */
function missingArgumentMessage(callee, missing) {
  return `${callee} is missing its required argument${missing.length === 1 ? "" : "s"} ${missing.map((m) => `'${m}'`).join(", ")}.`;
}

/**
 * A `call`, with the raft (group 1) and the module (group 2), on one line, as
 * the module references are found (see `getModuleInfo` in document-index.js).
 */
const MODULE_CALL_REGEX = /(?<![$@%\w-])call[ \t]+(?:([A-Za-z][\w-]*)::)?([A-Za-z][\w-]*)/gi;

/**
 * The `call`s in `maskedText` of a module without a named raft
 * (`call Raft::Name`), which can't be looked up in the workspace: the name
 * and its offset, the offset of the `(` (-1 when there is none), and whether
 * the call ends right after the name (`bare`: `call Name;`). With neither, the
 * call is still being typed.
 *
 * @param {string} maskedText - Strings and comments blanked
 * @returns {{ name: string, start: number, open: number, bare: boolean }[]}
 */
function findModuleCalls(maskedText) {
  const moduleCalls = [];
  for (const match of maskedText.matchAll(MODULE_CALL_REGEX)) {
    const [whole, raft, name] = match;
    const end = /** @type {number} */ (match.index) + whole.length;
    // `call` in an unquoted argument (`Log-Information please call Bob;`).
    if (raft || !isStatementStart(maskedText, /** @type {number} */ (match.index))) continue;
    const next = /^\s*([(;])/.exec(maskedText.slice(end, end + 200));
    moduleCalls.push({ name, start: end - name.length, open: next?.[1] === "(" ? end + next[0].length - 1 : -1, bare: next?.[1] === ";" });
  }
  return moduleCalls;
}

/**
 * The module's name closest to `name`, when `name` looks like a typo of it.
 * Not one that differs only in its numbers: `Deploy-Web2` next to a
 * `Deploy-Web1` is a module of its own, not a slip.
 *
 * @param {string} name
 * @param {string[]} candidates
 * @returns {string | undefined}
 */
function closestModule(name, candidates) {
  const withoutDigits = (/** @type {string} */ s) => s.toLowerCase().replace(/\d+/g, "");
  return closestMatch(name, candidates.filter((candidate) => withoutDigits(candidate) !== withoutDigits(name)));
}

/** How many different unknown modules one check compares with all known ones. */
const MAX_UNKNOWN_MODULES_COMPARED = 100;

/**
 * {@link closestModule} for many calls: each name is looked up once, and only
 * the first {@link MAX_UNKNOWN_MODULES_COMPARED} at all. A script that calls
 * more modules that aren't in the workspace has them on the server, and
 * comparing every one with every known module would hold up the editor.
 *
 * @param {() => string[]} listNames - Called when the first name is looked up
 * @returns {(name: string) => string | undefined}
 */
function createModuleSuggester(listNames) {
  /** @type {Map<string, string | undefined>} */
  const suggestions = new Map();
  /** @type {string[] | undefined} */
  let names;
  return (name) => {
    const key = name.toLowerCase();
    if (!suggestions.has(key) && suggestions.size < MAX_UNKNOWN_MODULES_COMPARED) {
      names ??= listNames();
      suggestions.set(key, closestModule(name, names));
    }
    return suggestions.get(key);
  };
}

/**
 * A module's parameters as {@link findArgumentProblems} takes them.
 *
 * @param {import("./scanner").ModuleParameter[]} params
 * @returns {{ name: string, required: boolean }[]}
 */
function moduleArguments(params) {
  return params.map((p) => ({ name: p.name, required: !p.optional }));
}

/**
 * The checks of a `call`:
 * - `unknown-module`, a hint: no file declares the module, but there is one
 *   with a similar name. Only then, and only a hint, as the module may be in a
 *   raft that isn't in the workspace.
 * - `missing-required-argument` and `unknown-argument`, warnings: the call
 *   doesn't match the module's declaration, which, unlike an operation's
 *   documentation, lists all it takes.
 *
 * Nothing is reported for a module of a named raft (`call Raft::Name`), one
 * declared more than once, or, until the workspace is indexed, one of another
 * file.
 *
 * @param {vscode.TextDocument} document
 * @param {string} maskedText - The document with strings and comments
 *   blanked, offsets unchanged
 * @param {string} text - The document's text
 * @param {ListKnownModules} listKnownModules
 * @returns {vscode.Diagnostic[]}
 */
function findModuleCallDiagnostics(document, maskedText, text, listKnownModules) {
  /** @type {vscode.Diagnostic[]} */
  const issues = [];
  const moduleCalls = findModuleCalls(maskedText);
  if (moduleCalls.length === 0) return issues;

  // Asked for only when needed: the first time, this has the workspace read.
  const known = callsOtherModules(document) ? listKnownModules() : [];
  const calls = findTopLevelCommas(maskedText, moduleCalls.filter((c) => c.open !== -1).map((c) => c.open), OPERATION_ARGUMENT_NESTING);
  const lookup = createModuleLookup(document, known ?? []);
  const suggest = createModuleSuggester(() => listModuleNames(document, known ?? []));

  for (const { name, start, open, bare } of moduleCalls) {
    const modules = lookup(name);
    if (modules.length === 0) {
      if (!known) continue;
      const suggestion = suggest(name);
      if (suggestion) {
        issues.push(offsetDiagnostic(document, start, start + name.length,
          `No file in the workspace declares a module '${name}'. Did you mean '${suggestion}'?`,
          vscode.DiagnosticSeverity.Hint, "unknown-module"));
      }
      continue;
    }
    const [{ params }] = modules;
    if (modules.length > 1 || !params) continue;
    const call = bare ? { named: [], positional: false } : calls && open !== -1 ? parseCallArguments(maskedText, text, open, calls) : null;
    const problems = call && findArgumentProblems(name, null, call, moduleArguments(params));
    if (!call || !problems) continue;
    for (const argument of call.named) {
      if (params.some((p) => p.name.toLowerCase() === argument.name.toLowerCase())) continue;
      const typo = problems.typos.find((t) => t.start === argument.start);
      issues.push(offsetDiagnostic(document, argument.start, argument.start + argument.name.length,
        `Module '${name}' has no parameter '${argument.name}'.${typo ? ` Did you mean '${typo.suggestion}'?` : ""}`,
        vscode.DiagnosticSeverity.Warning, "unknown-argument"));
    }
    if (problems.missing.length) {
      issues.push(offsetDiagnostic(document, start, start + name.length, missingArgumentMessage(`The call of module '${name}'`, problems.missing),
        vscode.DiagnosticSeverity.Warning, "missing-required-argument"));
    }
  }
  return issues;
}

/**
 * Gets the diagnostic code as a string, unwrapping the `{ value, target }`
 * object form; returns '' when the diagnostic has no code.
 * @param {vscode.Diagnostic} diagnostic
 * @returns {string}
 */
function getDiagnosticCode(diagnostic) {
  const code = diagnostic.code;
  if (code === undefined || code === null) return "";
  if (typeof code === "object") return String(code.value);
  return String(code);
}

// ============================================================
// UNBALANCED SYMBOLS
// ============================================================

/**
 * Creates a diagnostic for unbalanced symbols.
 * @param {number} count - Current count (positive = unclosed, negative = extra closing)
 * @param {number} lastPos - Document offset of the symbol to report: the
 *   outermost still-open opener when `count > 0`, or the extra closer when
 *   `count < 0`
 * @param {string} openChar - Opening character ('{', '(', '[')
 * @param {string} closeChar - Closing character ('}', ')', ']')
 * @param {string} name - Display name ('brace', 'parenthesis', 'bracket')
 * @param {vscode.TextDocument} document - The document
 * @returns {vscode.Diagnostic | null}
 */
function createUnbalancedDiagnostic(count, lastPos, openChar, closeChar, name, document) {
  if (count === 0) return null;

  const pos = document.positionAt(lastPos);
  const lineNum = pos.line + 1;
  const colNum = pos.character + 1;
  const message = count > 0
    ? `Unclosed ${name}(s): ${count} '${openChar}' not closed (first at line ${lineNum}, col ${colNum})`
    : `Unexpected closing ${name}: Extra '${closeChar}' at line ${lineNum}, col ${colNum}`;

  return createDiagnostic(
    new vscode.Range(pos, document.positionAt(lastPos + 1)),
    message,
    vscode.DiagnosticSeverity.Error,
    "unbalanced-symbol"
  );
}

/**
 * The settings the checks read -- the live settings object from extension.js.
 *
 * @typedef {object} DiagnosticsContext
 * @property {Readonly<Record<string, string>>} [diagnosticRules] - The
 *   `otterscript.diagnostics.rules` setting: diagnostic code -> `"off"` or a
 *   severity override (see {@link applyDiagnosticRules})
 * @property {string} [adaptiveCardMaxVersion] - The
 *   `otterscript.adaptiveCards.maxVersion` setting: the highest Adaptive Card
 *   version the target host supports
 */

/** @typedef {import("./document-index").ListKnownModules} ListKnownModules */

/**
 * Every diagnostic code this extension emits. Each one can be switched off or
 * re-ranked via the `otterscript.diagnostics.rules` setting, whose schema in
 * package.json must list exactly these codes (guarded by a unit test).
 * @type {ReadonlyArray<string>}
 */
const DIAGNOSTIC_CODES = Object.freeze([
  // -- Syntax & balance
  "unbalanced-symbol",
  "missing-dollar",
  "assignment-in-condition",
  "invalid-operator",
  "incorrect-for-usage",
  "misplaced-global",
  "nested-lock",
  "break-outside-loop",
  "orphaned-block",
  "duplicate-map-key",
  "duplicate-module",
  "unknown-module",
  "unused-variable",
  // -- Unknown names & arity
  "unknown-scalar-function",
  "unknown-vector-function",
  "unknown-map-function",
  "unknown-operation",
  "unknown-namespace",
  "too-many-arguments",
  "too-few-arguments",
  "missing-required-argument",
  "unknown-argument",
  // -- Execution directives (`with ... {`) and `await`
  "unknown-with-directive",
  "invalid-with-directive-value",
  "unknown-await-token",
  // -- Text templates (`<% %>`)
  "template-unexpected-close",
  "template-unclosed",
  "template-end-keyword",
  "template-missing-brace",
  "template-in-expression",
  "template-json-syntax",
  // -- Adaptive Cards
  "adaptivecard-missing-version",
  "adaptivecard-unknown-type",
  "adaptivecard-invalid-value",
  "adaptivecard-version-too-low",
  "adaptivecard-version-too-high",
  "adaptivecard-templating-keyword",
  "adaptivecard-unknown-target",
  "adaptivecard-duplicate-id",
  "adaptivecard-content-type",
  "adaptivecard-webhook-submit",
]);

/**
 * `otterscript.diagnostics.rules` values other than `"off"`, mapped to the
 * severity they force.
 * @type {Readonly<Record<string, vscode.DiagnosticSeverity>>}
 */
const RULE_SEVERITIES = Object.freeze({
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  information: vscode.DiagnosticSeverity.Information,
  hint: vscode.DiagnosticSeverity.Hint,
});

/**
 * Applies the user's per-code rules: drops diagnostics whose code is set to
 * `"off"` and overrides the severity of those set to a severity name.
 * Diagnostics with no rule, or an unrecognized rule value, pass through
 * unchanged. Mutates the severity of the surviving diagnostics in place.
 *
 * @param {vscode.Diagnostic[]} issues
 * @param {Readonly<Record<string, string>> | undefined} rules
 * @returns {vscode.Diagnostic[]}
 */
function applyDiagnosticRules(issues, rules) {
  if (!rules || Object.keys(rules).length === 0) return issues;
  return issues.filter((issue) => {
    const rule = rules[getDiagnosticCode(issue)];
    if (rule === "off") return false;
    // Own keys only: `in` would also match inherited names such as
    // "constructor" and assign a function as the severity.
    if (rule !== undefined && Object.hasOwn(RULE_SEVERITIES, rule)) issue.severity = RULE_SEVERITIES[rule];
    return true;
  });
}

/**
 * What surrounds a statement, for {@link findMisplacedStatementDiagnostics};
 * `keyword` is what {@link blockKeyword} gives.
 *
 * @typedef {{ keyword: string | null, inModule: boolean, inLoop: boolean, inLock: boolean }} BlockContext
 */

/**
 * The block each of these can only follow.
 * @type {ReadonlyMap<string, string>}
 */
const CONTINUED_BLOCKS = new Map([["else", "if"], ["catch", "try"]]);

/**
 * The keyword of a block, lower-cased; `else if` counts as an `if`, since an
 * `else` may follow it. Null when the header starts with anything else: a
 * statement without its `;` before the keyword (`set $x = 1` above an `if`)
 * hides which block it is.
 *
 * @param {string} header - The text before the block's `{`, trimmed
 * @returns {string | null}
 */
function blockKeyword(header) {
  if (!header) return "";
  if (/^else\s+if\b/i.test(header)) return "if";
  return /^(?:if|else|try|catch|foreach|for|with|module)\b/i.exec(header)?.[0].toLowerCase() ?? null;
}

/**
 * Statements that Inedo's specification allows only in some places:
 * - `misplaced-global`, an error: `global $x = 1;` after another statement
 *   or in a block, which Otter rejects ('"global" keywords are only valid at
 *   the beginning of a script')
 * - `nested-lock`: a `with lock` inside another one, an error that ends the
 *   run and that no `try` catches
 * - `break-outside-loop`: `break;` or `continue;` with no `foreach` around
 *   it, which only logs a warning
 * - `orphaned-block`, an error: an `else` that doesn't follow an `if` block,
 *   or a `catch` that doesn't follow a `try` one, which Otter rejects
 *   ('Unexpected keyword')
 *
 * A module's body runs where it is called, so what surrounds its declaration
 * says nothing about it, and a `break` in it may end the caller's loop.
 *
 * @param {vscode.TextDocument} document
 * @param {string} maskedText - The document with strings and comments
 *   blanked, offsets unchanged
 * @param {string} text - The document's text
 * @returns {vscode.Diagnostic[]}
 */
function findMisplacedStatementDiagnostics(document, maskedText, text) {
  /** @type {vscode.Diagnostic[]} */
  const issues = [];
  /**
   * @param {number} start
   * @param {string} word - What to mark, from `start`
   * @param {string} message
   * @param {string} code
   * @param {vscode.DiagnosticSeverity} [severity]
   */
  const report = (start, word, message, code, severity = vscode.DiagnosticSeverity.Warning) => {
    issues.push(offsetDiagnostic(document, start, start + word.length, message, severity, code));
  };

  /** Each `with lock` block's `{`, with its `lock` directive. */
  const locks = new Map();
  for (const { headerEnd, directives } of findExecutionDirectives(maskedText, text).withs) {
    const lock = directives.find((d) => d.name.toLowerCase() === "lock");
    if (lock) locks.set(headerEnd, lock);
  }

  const code = blankBracedVariables(maskedText);
  /** @type {BlockContext} */
  let context = { keyword: "", inModule: false, inLoop: false, inLock: false };
  /** @type {BlockContext[]} */
  const outer = [];
  // Whether a statement other than a global declaration comes before this one.
  let hasStatement = false;
  // The keyword of the block right before this statement: "" when another
  // statement is, null when it isn't known (an unmatched `}`). Not used in
  // what may be a template, as `code` may lack some of its tags.
  const mayBeTemplate = mayUseTemplateTags(text);
  /** @type {string | null} */
  let previous = "";
  let start = 0;
  for (const { index: end, 0: symbol } of code.matchAll(/[{};]/g)) {
    // The statement, or the block's header, that ends here.
    const statement = code.slice(start, end);
    const trimmed = statement.trim();
    const wordStart = start + statement.length - statement.trimStart().length;
    const word = /^[A-Za-z][\w-]*/.exec(trimmed)?.[0] ?? "";
    const keyword = word.toLowerCase();
    start = end + 1;

    if (keyword === "global" && /^global\s+[$@%_]/i.test(trimmed)) {
      if (hasStatement || outer.length > 0) {
        report(wordStart, word,
          "A global declaration must come before every other statement: here it's a script error, and the script doesn't run. Move it to the top, or use 'set global'.",
          "misplaced-global", vscode.DiagnosticSeverity.Error);
      }
    } else if ((trimmed || symbol === "{") && keyword !== "module" && !context.inModule) {
      hasStatement = true;
    }
    if (/^(?:break|continue)$/i.test(trimmed) && symbol === ";" && !context.inLoop && !context.inModule) {
      report(wordStart, word, `'${word}' outside a 'foreach' block does nothing but log a warning.`, "break-outside-loop");
    }

    const continued = CONTINUED_BLOCKS.get(keyword);
    if (symbol === "{" && continued && previous !== null && previous !== continued && !mayBeTemplate) {
      report(wordStart, word, `'${word}' without ${continued === "if" ? "an" : "a"} '${continued}' block right before it.`,
        "orphaned-block", vscode.DiagnosticSeverity.Error);
    }

    if (symbol === "{") {
      const lock = locks.get(end);
      if (lock && context.inLock) {
        report(lock.nameStart, lock.name,
          "A 'lock' block inside another one ends the run with an error. Lock only the outer block.", "nested-lock");
      }
      outer.push(context);
      const block = blockKeyword(trimmed);
      context = block === "module"
        ? { keyword: block, inModule: true, inLoop: false, inLock: false }
        : {
          keyword: block,
          inModule: context.inModule,
          inLoop: context.inLoop || block === "foreach",
          inLock: context.inLock || lock !== undefined,
        };
      previous = "";
    } else if (symbol === "}") {
      const parent = outer.pop();
      previous = parent ? context.keyword : null;
      context = parent ?? context;
    } else if (trimmed) {
      previous = "";
    }
  }
  return issues;
}

/**
 * Matches a `Namespace::` qualifier: a bare identifier followed by `::` and then
 * a letter (the operation name). Group 1 is the char before the token so we can
 * reject mid-token matches; group 2 is the namespace token itself.
 * @type {RegExp}
 */
const NAMESPACE_QUALIFIER_REGEX = /(^|[^A-Za-z0-9_$@:])([A-Za-z][A-Za-z0-9]*)::(?=[A-Za-z])/g;

// -- Text-template (`<% ... %>`) structural checks --------------------------
/**
 * Tag body that is only a block-terminator keyword (`end`, `endforeach`, ...).
 * @type {RegExp}
 */
const TEMPLATE_END_KEYWORD_REGEX = /^\s*(end(?:if|for|foreach|while)?)\s*$/i;
/**
 * Tag body that opens a `{ }` block: `if` / `foreach` / `while`, optionally
 * after `}` / `else`, or context-binding `for server|role|directory|deployable`.
 * Bare `for i = ... ` / `for $x in ...` is left to the `incorrect-for-usage`
 * check, which owns that misuse.
 * @type {RegExp}
 */
const TEMPLATE_BLOCK_OPENER_REGEX =
  /^\s*(?:\}\s*)?(?:else\s+)?(?:(?:if|foreach|while)\b|for\s+(?:server|role|directory|deployable)\b)/i;

/**
 * Builds an OtterScript diagnostic spanning `[start, end)` on one line.
 *
 * @param {number} lineIndex
 * @param {number} start
 * @param {number} end
 * @param {string} message
 * @param {vscode.DiagnosticSeverity} severity
 * @param {string} code - Diagnostic code; one of {@link DIAGNOSTIC_CODES}
 * @returns {vscode.Diagnostic}
 */
function lineDiagnostic(lineIndex, start, end, message, severity, code) {
  return createDiagnostic(new vscode.Range(lineIndex, start, lineIndex, end), message, severity, code);
}

/**
 * Builds an OtterScript diagnostic spanning the document offsets `[start, end)`.
 *
 * @param {vscode.TextDocument} document
 * @param {number} start
 * @param {number} end
 * @param {string} message
 * @param {vscode.DiagnosticSeverity} severity
 * @param {string} code - Diagnostic code; one of {@link DIAGNOSTIC_CODES}
 * @returns {vscode.Diagnostic}
 */
function offsetDiagnostic(document, start, end, message, severity, code) {
  return createDiagnostic(new vscode.Range(document.positionAt(start), document.positionAt(end)), message, severity, code);
}

/**
 * Finds the first segment containing `needle` as a literal substring, and
 * returns its source position. Used to locate a keyword within a tag body
 * that may have been accumulated across several physical lines -- the
 * keyword itself is assumed to live wholly within one of those lines (a
 * realistic assumption; nobody splits `foreach` across a line break).
 *
 * @param {{ lineIndex: number, startCol: number, text: string }[]} segments
 * @param {string} needle
 * @returns {{ lineIndex: number, col: number } | null}
 */
function locateInSegments(segments, needle) {
  for (const seg of segments) {
    const idx = seg.text.indexOf(needle);
    if (idx !== -1) return { lineIndex: seg.lineIndex, col: seg.startCol + idx };
  }
  return null;
}

/**
 * The `template-end-keyword` and `template-missing-brace` checks: given one
 * complete `<% ... %>` tag's body -- possibly accumulated across multiple
 * physical lines -- flags a bare terminator keyword (`<% end %>`) or a block
 * opener missing its `{` (`<% foreach ... %>` with no brace before `%>`).
 *
 * @param {{ lineIndex: number, startCol: number, text: string }[]} segments -
 *   One entry per physical line the tag body spans, in source order.
 * @param {vscode.Diagnostic[]} issues
 * @returns {void}
 */
function checkTagBody(segments, issues) {
  const body = segments.map((s) => s.text).join("\n");

  const endKw = body.match(TEMPLATE_END_KEYWORD_REGEX);
  if (endKw) {
    const kw = endKw[1];
    const loc = /** @type {{ lineIndex: number, col: number }} */ (locateInSegments(segments, kw));
    issues.push(lineDiagnostic(
      loc.lineIndex, loc.col, loc.col + kw.length,
      `'<% ${kw} %>' is not OtterScript - close a template block with '<% } %>'`,
      vscode.DiagnosticSeverity.Warning,
      "template-end-keyword"
    ));
    return; // a terminator tag is never also a block opener
  }

  if (!body.includes("{") && TEMPLATE_BLOCK_OPENER_REGEX.test(body)) {
    const kwMatch = /** @type {RegExpMatchArray} */ (body.match(/\b(?:if|foreach|for|while)\b/i));
    const kwText = kwMatch[0];
    const loc = /** @type {{ lineIndex: number, col: number }} */ (locateInSegments(segments, kwText));
    issues.push(lineDiagnostic(
      loc.lineIndex, loc.col, loc.col + kwText.length,
      `'<% ${kwText} ... %>' must open a block - add '{' before '%>'`,
      vscode.DiagnosticSeverity.Warning,
      "template-missing-brace"
    ));
  }
}

/**
 * Emits the `<% %>` diagnostics for one line of a template-aware document:
 * tag balance (`template-unexpected-close`; `template-unclosed` is reported by
 * the caller at the end), the tag-body checks of {@link checkTagBody} once a
 * tag closes, and `template-in-expression` (a tag inside an unclosed
 * expression). Consumes the line with its strings and the tags' comments
 * masked (delimiters still visible); pushes onto `issues` and advances the cross-line `tagBalance` /
 * `exprState` / `tagBody`.
 *
 * @param {string} tagView - `maskTemplateStrings` output for the line
 * @param {number} lineIndex
 * @param {vscode.Diagnostic[]} issues
 * @param {{ count: number, lastLine: number, lastCol: number, escaped: number }} tagBalance
 * @param {{ depth: number }} exprState - Unclosed OtterScript-expression depth
 *   in the literal text (`$(`, `%(`, `@(`, `$Name(`), carried across lines.
 * @param {{ segments: { lineIndex: number, startCol: number, text: string }[] }} tagBody -
 *   The currently-open tag's body, accumulated one segment per physical line
 *   it spans ({@link checkTagBody} runs once the closing `%>` is reached,
 *   however many lines away that is).
 * @returns {void}
 */
function checkTemplateTags(tagView, lineIndex, issues, tagBalance, exprState, tagBody) {
  // Where, on THIS line, the currently-open tag's body segment begins. Stays
  // 0 for a line that starts already inside a tag opened on a previous line.
  let segmentStart = 0;

  // Tag balance: `<%` / `%>` pairs (mirrors the brace/paren/bracket balance loop).
  // template-in-expression: a `<%` reached while an OtterScript expression
  //   opened in the literal text is still unclosed -- text templating and
  //   expressions cannot nest.
  for (let col = 0; col < tagView.length; col++) {
    const ch = tagView[col];
    const next = tagView[col + 1];

    // An escaped tag (``<`% ... %>``) is text, and so is the `%>` that ends it.
    if (tagBalance.count === 0 && tagView.startsWith("<`%", col)) {
      tagBalance.escaped++;
      col += 2;
      continue;
    }

    if (ch === "<" && next === "%") {
      if (tagBalance.count === 0 && exprState.depth > 0) {
        issues.push(lineDiagnostic(
          lineIndex, col, col + 2,
          "Template tag inside an unclosed expression - '<% %>' and OtterScript expressions cannot be mixed",
          vscode.DiagnosticSeverity.Warning,
          "template-in-expression"
        ));
        exprState.depth = 0; // one report per stuck region
      }
      if (tagBalance.count === 0) {
        tagBalance.lastLine = lineIndex;
        tagBalance.lastCol = col;
        segmentStart = col + 2;
      }
      tagBalance.count++;
      col++;
      continue;
    }

    if (ch === "%" && next === ">") {
      if (tagBalance.count === 0 && tagBalance.escaped > 0) {
        tagBalance.escaped--;
      } else if (tagBalance.count === 0) {
        issues.push(lineDiagnostic(
          lineIndex, col, col + 2,
          "Unexpected '%>' - no matching '<%'",
          vscode.DiagnosticSeverity.Error,
          "template-unexpected-close"
        ));
      } else {
        tagBalance.count--;
        if (tagBalance.count === 0) {
          // The tag closes here -- run the tag-body checks over its full
          // body, however many lines it took to get here, then start fresh.
          tagBody.segments.push({ lineIndex, startCol: segmentStart, text: tagView.slice(segmentStart, col) });
          checkTagBody(tagBody.segments, issues);
          tagBody.segments = [];
        }
      }
      col++;
      continue;
    }

    // -- Expression-depth tracking, only in literal text (not inside a tag).
    if (tagBalance.count === 0) {
      if ((ch === "$" || ch === "%" || ch === "@") && next === "(") {
        exprState.depth++;
        col++;
      } else if (ch === "$" && next && /[A-Za-z]/.test(next)) {
        let j = col + 1;
        while (j < tagView.length && /[A-Za-z0-9_]/.test(tagView[j])) j++;
        if (tagView[j] === "(") {
          exprState.depth++;
          col = j;
        }
      } else if (ch === ")" && exprState.depth > 0) {
        exprState.depth--;
      }
    }
  }

  // The tag is still open at end of line -- record this line's contribution
  // and keep accumulating on the next one.
  if (tagBalance.count > 0) {
    tagBody.segments.push({ lineIndex, startCol: segmentStart, text: tagView.slice(segmentStart) });
  }
}

/**
 * Where the condition of an `if` line ends: at the `{` that opens its body
 * (outside parentheses), or at the end of the line when the brace is on a
 * later line. A braced variable such as `${my var}` is part of the condition,
 * not the body.
 *
 * @param {string} line - Masked by `maskNonCodeSpans`
 * @returns {number} Index just past the condition, or -1 when the line isn't
 *   an `if` statement
 */
function findIfConditionEnd(line) {
  const start = /^\s*if\b/i.exec(line);
  if (!start) return -1;
  let depth = 0;
  for (let i = start[0].length; i < line.length; i++) {
    const ch = line[i];
    if (ch === "(") depth++;
    else if (ch === ")") { if (depth > 0) depth--; }
    else if (ch === "{") {
      if ("$@%".includes(line[i - 1])) {
        const close = line.indexOf("}", i);
        if (close === -1) return line.length;
        i = close;
      } else if (depth === 0) {
        return i;
      }
    }
  }
  return line.length;
}

/**
 * Updates diagnostics for an OtterScript document.
 * Performs a full scan of the document and reports all issues.
 *
 * A check that throws is logged with the file, and the file keeps its last
 * diagnostics: otherwise the error would reach only VS Code's Extension Host
 * log, and the Problems panel would quietly stop following the edits. Each
 * run is logged at debug level, with its time, for reports of a slow file.
 *
 * @param {vscode.TextDocument} document - Document to analyze
 * @param {vscode.DiagnosticCollection} collection - Target diagnostics collection
 * @param {DiagnosticsContext} ctx - The settings the checks read
 * @param {ListKnownModules} [listKnownModules] - (default: no other file
 *   declares any)
 * @returns {void}
 */
function updateDiagnostics(document, collection, ctx, listKnownModules = () => []) {
  if (document.languageId !== "otterscript" || isReadOnlyView(document)) return;

  const file = vscode.workspace.asRelativePath(document.uri);
  const started = performance.now();
  /** @type {vscode.Diagnostic[]} */
  let issues;
  try {
    issues = findDocumentDiagnostics(document, ctx, listKnownModules);
  } catch (err) {
    log.error(`Diagnostics failed for ${file}; its last ones are kept:`, err);
    return;
  }
  collection.set(document.uri, issues);
  log.debug(`Checked ${file}: ${issues.length} problem(s) in ${Math.round(performance.now() - started)} ms`);
}

/**
 * Every diagnostic for an OtterScript document, after the
 * `otterscript.diagnostics.rules` setting.
 *
 * @param {vscode.TextDocument} document - Document to analyze
 * @param {DiagnosticsContext} ctx - The settings the checks read
 * @param {ListKnownModules} listKnownModules
 * @returns {vscode.Diagnostic[]}
 */
function findDocumentDiagnostics(document, ctx, listKnownModules) {
  const text = document.getText();

  const { diagnosticRules, adaptiveCardMaxVersion } = ctx;

  // -- Symbol-balance state (text is pre-masked by shared scanner helpers)
  const symbols = [
    { count: 0, lastPos: -1, open: "{", close: "}", name: "brace" },
    { count: 0, lastPos: -1, open: "(", close: ")", name: "parenthesis" },
    { count: 0, lastPos: -1, open: "[", close: "]", name: "bracket" },
  ];
  const scanState = createCodeScanState();
  /** @type {vscode.Diagnostic[]} */
  const issues = [];

  // -- Text-template mode: when the document uses `<% ... %>` tags, the literal
  //    output text (JSON, Markdown, ...) between tags is NOT OtterScript. Blank
  //    it before the code checks run, and separately run the `<% %>` structural
  //    checks on a view where the delimiters are still visible.
  const templateAware = documentUsesTemplateTags(text);
  const tplState = createTemplateScanState();
  const tagScanState = createTemplateScanState();
  const tagBalance = { count: 0, lastLine: -1, lastCol: -1, escaped: 0 };
  const tplExprState = { depth: 0 };
  /** @type {{ segments: { lineIndex: number, startCol: number, text: string }[] }} */
  const tagBody = { segments: [] };

  // -- Split into lines for line-by-line processing
  const lines = text.split("\n");

  // -- Process all lines. Each masked line is also kept so the cross-line
  //    checks at the end can run over the whole masked document at once.
  const maskedLines = [];
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const raw = lines[lineIndex];

    if (templateAware) {
      checkTemplateTags(maskTemplateStrings(raw, tagScanState), lineIndex, issues, tagBalance, tplExprState, tagBody);
    }

    const line = templateAware
      ? maskNonCodeSpans(maskOutsideTemplateTags(raw, tplState), scanState)
      : maskNonCodeSpans(raw, scanState);
    maskedLines.push(line);

    // ------------------------------------------------------------
    // Missing '$' in if conditions
    // ------------------------------------------------------------
    const missingDollarDiagnostic = checkMissingDollar(line, lineIndex, NON_VARIABLE_IDENTIFIERS);
    if (missingDollarDiagnostic) {
      issues.push(missingDollarDiagnostic);
    }

    // ------------------------------------------------------------
    // A line that starts inside a call's parentheses starts with an argument
    // or its value, not with an operation.
    const startsInParens = symbols.some((sym) => sym.open === "(" && sym.count > 0);

    // Character-by-character symbol balance checks. An extra closer is
    // reported immediately; still-open symbols are reported after the loop.
    // ------------------------------------------------------------
    for (let col = 0; col < line.length; col++) {
      const ch = line[col];

      for (const sym of symbols) {
        if (ch === sym.open) {
          sym.count++;
          if (sym.count === 1) {
            sym.lastPos = document.offsetAt(new vscode.Position(lineIndex, col));
          }
          break;
        }

        if (ch === sym.close) {
          if (sym.count === 0) {
            // Unexpected closing - report immediately
            const pos = document.offsetAt(new vscode.Position(lineIndex, col));
            const diag = createUnbalancedDiagnostic(-1, pos, sym.open, sym.close, sym.name, document);
            if (diag) issues.push(diag);
          } else {
            sym.count--;
          }
          break;
        }
      }
    }

    // ============================================================
    // SYMBOL DETECTION
    // ============================================================
    // -- Unknown `$Name(`, `@Name(` and `%Name(` functions
    for (const match of line.matchAll(FUNCTION_CALL_REGEX)) {
      const [, sigil, name] = match;
      const docs = FUNCTION_TABLES[/** @type {"$" | "@" | "%"} */ (sigil)];
      const kind = FUNCTION_KINDS[/** @type {"$" | "@" | "%"} */ (sigil)];
      if (lookupOwn(docs, name)) continue;
      const start = /** @type {number} */ (match.index) + 1;
      issues.push(lineDiagnostic(
        lineIndex, start, start + name.length,
        `Unknown ${kind} function '${sigil}${name}'`,
        vscode.DiagnosticSeverity.Warning,
        `unknown-${kind}-function`
      ));
    }

    // -- Detect unknown operations. Only a word in operation position counts:
    //    the first word of a statement (after the line start, `{`, `}` or
    //    `;`, optionally behind `Namespace::`). Dashed words elsewhere are
    //    names, which Inedo's grammar lets contain dashes too -- variables
    //    (`$my-var`), map keys and parameter names (`my-key: 1`, also when
    //    one starts a line), module names (`call My-Module`) and implicit
    //    string arguments (`Ensure-Thing My-Arg`).
    for (const match of line.matchAll(/\b([A-Za-z][A-Za-z0-9-]*)\b/g)) {
      const name = match[1];
      const index = /** @type {number} */ (match.index);

      // When the token is the operation half of `UnknownNs::Do-Thing`, the
      // unknown-namespace check below already flags the real problem -- don't
      // also report the operation name as unknown.
      const qualifier = namespaceBefore(line, index);
      if (qualifier && !isKnownPrefix(qualifier)) continue;
      // A known namespace whose operations aren't documented: nothing to compare against.
      if (qualifier && !isBuiltInPrefix(qualifier) && !DOCUMENTED_OPERATION_NAMESPACES.has(qualifier.toLowerCase())) continue;

      // Looked up from the index, not by a regex over the text before it,
      // which made a long line quadratic (see isStatementStart).
      if (!isStatementStart(line, qualifier ? index - qualifier.length - 2 : index)) continue;
      if (/^\s*(?::|=>)/.test(line.slice(match.index + name.length))) continue;

      if (
        name.includes("-") &&
        !lookupOwn(keywordDocs, name.toLowerCase()) &&
        !lookupOperation(name)
      ) {
        const start = match.index;
        issues.push(lineDiagnostic(
          lineIndex, start, start + name.length,
          `Unknown operation '${name}'`,
          vscode.DiagnosticSeverity.Warning,
          "unknown-operation"
        ));
      }
    }

    // ------------------------------------------------------------
    // Unknown "Namespace::" qualifiers
    // ------------------------------------------------------------
    // Flag `Frobnicate::Do-Thing` when `Frobnicate` is not a known OtterScript
    // namespace. A missing prefix is NOT flagged -- namespaces are optional.
    // Only where an operation can stand: in a value, `::` is part of a
    // resource's or feed's name (`From: global::AzureCreds`), and after `call`
    // it follows a raft's.
    for (const match of line.matchAll(NAMESPACE_QUALIFIER_REGEX)) {
      const token = match[2];
      if (isKnownPrefix(token)) continue;

      const tokenStart = match.index + match[1].length;
      if (!isStatementStart(line, tokenStart)) continue;
      if (startsInParens && line.slice(0, tokenStart).trim() === "") continue;

      issues.push(lineDiagnostic(
        lineIndex, tokenStart, tokenStart + token.length,
        `Unknown namespace '${token}'`,
        vscode.DiagnosticSeverity.Warning,
        "unknown-namespace"
      ));
    }

    // ------------------------------------------------------------
    // `if` conditions: assignment-like '=' and single '&' / '|'
    // ------------------------------------------------------------
    const conditionEnd = findIfConditionEnd(line);
    if (conditionEnd !== -1) {
      // -- Suggest '==' for '=' in conditions: only a hint, as Otter accepts it
      // and Inedo's own examples have it (`if $ListCount(@Servers) = 0`).
      // `line` is already a length-preserving masked version of the source line.
      // Only the condition is checked: a body on the same line
      // (`if $x { set $y = 1; }`) has real assignments.
      for (let j = 0; j < conditionEnd; j++) {
        if (line[j] !== "=") continue;

        const prev = line[j - 1];
        const next = line[j + 1];
        const isSingleEquals = prev !== "=" && prev !== "!" && prev !== "<" && prev !== ">"
          && next !== "=" && next !== ">";

        if (!isSingleEquals) continue;

        issues.push(lineDiagnostic(
          lineIndex, j, j + 1,
          "'=' in a condition: write '==' to make clear that it compares.",
          vscode.DiagnosticSeverity.Hint,
          "assignment-in-condition"
        ));
      }

      // -- Detect a lone '&' / '|' (OtterScript's logical operators are '&&' / '||').
      for (let j = 0; j < conditionEnd; j++) {
        const ch = line[j];
        if (ch === "&" || ch === "|") {
          const prev = line[j - 1];
          const next = line[j + 1];
          if (prev !== ch && next !== ch) {
            issues.push(lineDiagnostic(
              lineIndex, j, j + 1,
              `Invalid logical operator '${ch}'. Use '${ch}${ch}'.`,
              vscode.DiagnosticSeverity.Warning,
              "invalid-operator"
            ));
          }
        }
      }
    }

    // ------------------------------------------------------------
    // Incorrect 'for' usage as a loop
    // ------------------------------------------------------------
    // Matches: for i = 1 to 10, for $item in @list, for item in list, with
    // dashed names too ($item-name), in any case -- so the position comes from
    // the match, not a search for "for".
    const forLoopMatch = /^(\s*)for\s+([$@%]?[A-Za-z](?:[\w-]*[A-Za-z0-9])?)\s+(=|in)\s+/i.exec(line);
    if (forLoopMatch) {
      const startIndex = forLoopMatch[1].length;
      issues.push(lineDiagnostic(
        lineIndex, startIndex, startIndex + 3,
        "'for' in OtterScript does not perform iteration. Use 'foreach' for loops, or 'for server/role/directory' for context binding.",
        vscode.DiagnosticSeverity.Warning,
        "incorrect-for-usage"
      ));
    }
  }

  // -- Unbalanced opening braces, parentheses, brackets
  for (const sym of symbols) {
    if (sym.count > 0) {
      const diag = createUnbalancedDiagnostic(sym.count, sym.lastPos, sym.open, sym.close, sym.name, document);
      if (diag) issues.push(diag);
    }
  }

  // -- Unclosed `<%` template tag (mirrors the unbalanced-symbol report above)
  if (templateAware && tagBalance.count > 0) {
    issues.push(lineDiagnostic(
      tagBalance.lastLine, tagBalance.lastCol, tagBalance.lastCol + 2,
      `Unclosed template tag: '<%' not closed (first at line ${tagBalance.lastLine + 1}, col ${tagBalance.lastCol + 1})`,
      vscode.DiagnosticSeverity.Error,
      "template-unclosed"
    ));
  }

  // -- Duplicate map keys and modules, module calls, argument checks, `with` directives and
  //    `await` tokens, and (template-aware documents only) content-triggered
  //    Adaptive Card checks. Isolated in its own try/catch:
  //    these run over the whole joined document rather than per-line like
  //    every check above, so a bug here must not be able to wipe out the
  //    per-line diagnostics already collected above it.
  const joinedMasked = maskedLines.join("\n");
  try {
    issues.push(...findDuplicateMapKeyDiagnosticsFromMasked(document, joinedMasked));
    issues.push(...findArgumentCountDiagnosticsFromMasked(document, joinedMasked, text));
    issues.push(...findOperationArgumentDiagnosticsFromMasked(document, joinedMasked, text));
    issues.push(...findDuplicateModuleDiagnostics(document, maskedLines));
    issues.push(...findModuleCallDiagnostics(document, joinedMasked, text, listKnownModules));
    issues.push(...findExecutionDirectiveDiagnostics(document, joinedMasked, text));
    // A template takes only `if` and `foreach`, and its text isn't code.
    if (!templateAware) issues.push(...findMisplacedStatementDiagnostics(document, joinedMasked, text));
    issues.push(...findUnusedVariableDiagnostics(document, text));
    if (templateAware) {
      // Triggered by a literal "type": "AdaptiveCard" in the literal output.
      issues.push(...findAdaptiveCardDiagnostics(document, text, { maxVersion: adaptiveCardMaxVersion }));
      // Triggered by literal output that starts with `{` or `[`.
      const jsonProblem = findTemplateJsonProblem(text);
      if (jsonProblem) {
        issues.push(offsetDiagnostic(
          document, jsonProblem.start, jsonProblem.end, jsonProblem.message, vscode.DiagnosticSeverity.Warning, "template-json-syntax"
        ));
      }
    }
  } catch (err) {
    log.error(`Cross-line diagnostic scan failed for ${vscode.workspace.asRelativePath(document.uri)}:`, err);
  }

  return linkDiagnosticCodes(applyDiagnosticRules(issues, diagnosticRules));
}

/**
 * Where a diagnostic code links to from the Problems panel: the README's
 * table of every code, next to how to turn one off.
 */
const DIAGNOSTIC_CODES_HELP = "https://github.com/sighanse/otterscript-vscode#turning-individual-diagnostics-off";

/**
 * Turns each diagnostic's code into a link to {@link DIAGNOSTIC_CODES_HELP}
 * (`{ value, target }`, which VS Code shows as a clickable code). Done last,
 * so every check can set a plain string code; read a code back with
 * {@link getDiagnosticCode}.
 *
 * @param {vscode.Diagnostic[]} issues - Mutated in place
 * @returns {vscode.Diagnostic[]} `issues`
 */
function linkDiagnosticCodes(issues) {
  const target = vscode.Uri.parse(DIAGNOSTIC_CODES_HELP);
  for (const issue of issues) issue.code = { value: getDiagnosticCode(issue), target };
  return issues;
}

module.exports = {
  DIAGNOSTIC_CODES,
  applyDiagnosticRules,
  closestModule,
  checkMissingDollar,
  createUnbalancedDiagnostic,
  findDuplicateMapKeyDiagnosticsFromMasked,
  findArgumentProblems,
  findModuleCalls,
  getDiagnosticCode,
  hasArgumentText,
  moduleArguments,
  OPERATION_ARGUMENT_NESTING,
  parseCallArguments,
  updateDiagnostics,
};
