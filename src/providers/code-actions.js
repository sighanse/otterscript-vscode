// @ts-check
/**
 * @fileoverview Quick fixes for OtterScript diagnostics: the lightbulb fixes,
 * the per-code "Turn off" action, the Fix All command, and the internal
 * commands behind them.
 */

const vscode = require("vscode");
const {
  closestModule,
  DIAGNOSTIC_CODES,
  findArgumentProblems,
  findModuleCalls,
  getDiagnosticCode,
  hasArgumentText,
  moduleArguments,
  OPERATION_ARGUMENT_NESTING,
  parseCallArguments,
} = require("../diagnostics");
const {
  executionDirectiveDocs,
  FUNCTION_TABLES,
  NAMESPACES,
  operationArguments,
  operationDocs,
  operationForms,
} = require("../language-data");
const { hasPrefix } = require("../namespaces");
const {
  ARGUMENT_NAME_REGEX,
  blankBracedVariables,
  createCodeScanState,
  findOperationArgumentContext,
  findTopLevelCommas,
  maskComments,
  maskNonCodeSpans,
  mayUseTemplateTags,
  namespaceBefore,
} = require("../scanner");
const {
  codeView,
  createModuleLookup,
  getExecutionDirectives,
  getLineStartScanState,
  getMaskedTextBefore,
  getModuleNameAt,
  listModuleNames,
  MASKED_CONTEXT_MAX_LINES,
} = require("../document-index");
const { findTemplateJsonProblem } = require("../json-check");
const {
  createCardVersionFix,
  createContentTypeFix,
  createInvalidValueFix,
  createTemplatingKeywordFix,
  createToggleTargetFix,
} = require("../adaptivecard");
const {
  closestMatch,
  createQuickFix,
  isAvailableIn,
  log,
  lookupOwn,
} = require("../helpers");

/**
 * Creates a quick-fix that inserts a missing '$' at the diagnostic position.
 *
 * This code action appears in the lightbulb menu (💡) when a variable
 * is used without a '$' prefix in an if condition.
 *
 * @param {vscode.TextDocument} document - The document containing the diagnostic
 * @param {vscode.Diagnostic} diagnostic - The diagnostic with the missing '$' error
 * @returns {vscode.CodeAction} A code action that inserts '$' at the diagnostic position
 *
 * @example
 * // For diagnostic on "if x > 5"
 * // The action inserts "$" before "x" -> "if $x > 5"
 */
function createMissingDollarFix(document, diagnostic) {
  const uri = document.uri;
  const start = diagnostic.range.start;

  return createQuickFix("Insert missing '$'", diagnostic, (edit) => {
    edit.insert(uri, start, "$");
  });
}

/**
 * Creates a quick-fix that replaces invalid boolean operators.
 *
 * This code action appears in the lightbulb menu (💡) when a single
 * '&' or '|' is used instead of '&&' or '||'.
 *
 * @param {vscode.TextDocument} document - The document containing the diagnostic
 * @param {vscode.Diagnostic} diagnostic - The diagnostic with the invalid operator
 * @returns {vscode.CodeAction | null} Code action or null if replacement unknown
 *
 * @example
 * // For diagnostic on "&" -> creates action to replace with "&&"
 */
function createInvalidOperatorFix(document, diagnostic) {
  const text = document.getText(diagnostic.range);
  const replacement = text === "&" ? "&&" : text === "|" ? "||" : null;

  if (!replacement) return null;

  return createQuickFix(`Replace '${text}' with '${replacement}'`, diagnostic, (edit) => {
    edit.replace(document.uri, diagnostic.range, replacement);
  });
}

/**
 * Creates a quick-fix that replaces assignment-like '=' with '==' in conditions.
 *
 * @param {vscode.TextDocument} document - The document containing the diagnostic
 * @param {vscode.Diagnostic} diagnostic - The diagnostic with assignment-like usage
 * @returns {vscode.CodeAction | null} Code action or null if replacement unknown
 */
function createAssignmentInConditionFix(document, diagnostic) {
  const text = document.getText(diagnostic.range);
  if (text !== "=") return null;

  return createQuickFix("Replace '=' with '=='", diagnostic, (edit) => {
    edit.replace(document.uri, diagnostic.range, "==");
  });
}

/**
 * Creates a quick-fix that replaces incorrect 'for' loop usage with 'foreach'.
 * Only for the `for $item in @list` form, which then reads as a valid
 * `foreach`; the counting form (`for $i = 1 to 10`) has no `foreach`
 * equivalent, so it gets no fix.
 *
 * @param {vscode.TextDocument} document - The document containing the diagnostic
 * @param {vscode.Diagnostic} diagnostic - The diagnostic with the incorrect 'for' usage
 * @returns {vscode.CodeAction | null} A code action that replaces 'for' with
 *   'foreach', or null for the counting form
 */
function createForToForeachFix(document, diagnostic) {
  const line = document.lineAt(diagnostic.range.start.line).text;
  if (!/^\s*for\s+[$@%]?[A-Za-z](?:[\w-]*[A-Za-z0-9])?\s+in\s/i.test(line)) return null;

  return createQuickFix("Replace 'for' with 'foreach'", diagnostic, (edit) => {
    edit.replace(document.uri, diagnostic.range, "foreach");
  });
}

/**
 * Creates a quick-fix that replaces a template block terminator keyword
 * (`<% end %>`, `<% endforeach %>`, ...) with `}`, so it becomes `<% } %>`.
 * The diagnostic range covers exactly the keyword token.
 *
 * @param {vscode.TextDocument} document - The document containing the diagnostic
 * @param {vscode.Diagnostic} diagnostic - The `template-end-keyword` diagnostic
 * @returns {vscode.CodeAction} A code action that replaces the keyword with `}`
 */
function createTemplateEndFix(document, diagnostic) {
  return createQuickFix("Replace with '}'", diagnostic, (edit) => {
    edit.replace(document.uri, diagnostic.range, "}");
  });
}

/**
 * Creates the quick fix for a `template-json-syntax` diagnostic that has
 * one: removing a comma before `}` or `]`, adding a missing comma, quoting a
 * property name or escaping a backslash. Re-checks the document (VS Code
 * hands back only a diagnostic's public fields), and offers nothing when the
 * problem found is no longer the one at the diagnostic.
 *
 * @param {vscode.TextDocument} document - The document containing the diagnostic
 * @param {vscode.Diagnostic} diagnostic - The `template-json-syntax` diagnostic
 * @returns {vscode.CodeAction | null}
 */
function createTemplateJsonFix(document, diagnostic) {
  const problem = findTemplateJsonProblem(document.getText());
  if (!problem?.fix || problem.start !== document.offsetAt(diagnostic.range.start)) return null;
  const { start, end, text, title } = problem.fix;
  return createQuickFix(title, diagnostic, (edit) => {
    edit.replace(document.uri, new vscode.Range(document.positionAt(start), document.positionAt(end)), text);
  });
}

/**
 * The known namespace closest to `token` (canonical casing for a case-only
 * difference), or null when nothing is close enough to suggest.
 *
 * @param {string} token - The unrecognized namespace as written
 * @returns {string | null}
 */
function nearestNamespace(token) {
  return closestMatch(token, NAMESPACES) ?? null;
}

/**
 * Creates a quick-fix that replaces an unknown namespace token with the closest
 * known one (`Windoze::Op` -> `Windows::Op`, `proget::Op` -> `ProGet::Op`).
 * Preferred -- so Fix All applies it -- only for a casing difference.
 *
 * @param {vscode.TextDocument} document - The document containing the diagnostic
 * @param {vscode.Diagnostic} diagnostic - The unknown-namespace diagnostic; its
 *   range covers exactly the namespace token (no `::`)
 * @returns {vscode.CodeAction | null} Code action, or null when nothing is close
 */
function createUnknownNamespaceFix(document, diagnostic) {
  const token = document.getText(diagnostic.range);
  const suggestion = nearestNamespace(token);
  if (!suggestion || suggestion === token) return null;

  const action = createQuickFix(`Change namespace to '${suggestion}'`, diagnostic, (edit) => {
    edit.replace(document.uri, diagnostic.range, suggestion);
  });
  action.isPreferred = suggestion.toLowerCase() === token.toLowerCase();
  return action;
}

/**
 * A "Change to '<suggestion>'" fix that replaces the diagnostic's range.
 * Preferred -- so Fix All applies it -- only when just the casing differs;
 * a name that's merely close is a guess for the user to confirm.
 *
 * @param {vscode.TextDocument} document
 * @param {vscode.Diagnostic} diagnostic - Its range covers the name to replace
 * @param {string} suggestion
 * @param {string} [label] - How the title shows it (default: `suggestion`)
 * @returns {vscode.CodeAction}
 */
function createRenameFix(document, diagnostic, suggestion, label = suggestion) {
  const action = createQuickFix(`Change to '${label}'`, diagnostic, (edit) => {
    edit.replace(document.uri, diagnostic.range, suggestion);
  });
  action.isPreferred = suggestion.toLowerCase() === document.getText(diagnostic.range).toLowerCase();
  return action;
}

/**
 * Replaces an unknown function's name with the closest one of its sigil that
 * the selected product has (`$Substrng` -> `$Substring`).
 *
 * @param {vscode.TextDocument} document
 * @param {vscode.Diagnostic} diagnostic - An unknown-*-function diagnostic; its
 *   range covers the name, right after the sigil
 * @param {string} product - The `otterscript.product` setting
 * @returns {vscode.CodeAction | null} Code action, or null when nothing is close
 */
function createUnknownFunctionFix(document, diagnostic, product) {
  const { start } = diagnostic.range;
  if (start.character === 0) return null;
  const sigil = document.getText(new vscode.Range(start.translate(0, -1), start));
  const table = lookupOwn(FUNCTION_TABLES, sigil);
  if (!table) return null;
  const name = document.getText(diagnostic.range);
  const suggestion = closestMatch(name, Object.keys(table).filter((key) => isAvailableIn(table[key], product)));
  return suggestion && suggestion !== name ? createRenameFix(document, diagnostic, suggestion, `${sigil}${suggestion}`) : null;
}

/**
 * Replaces an unknown operation's name with the closest one the selected
 * product has -- behind `Namespace::`, the closest in that namespace
 * (`Copy-Fils` -> `Copy-Files`).
 *
 * @param {vscode.TextDocument} document
 * @param {vscode.Diagnostic} diagnostic - An unknown-operation diagnostic; its
 *   range covers the name
 * @param {string} product - The `otterscript.product` setting
 * @returns {vscode.CodeAction | null} Code action, or null when nothing is close
 */
function createUnknownOperationFix(document, diagnostic, product) {
  const name = document.getText(diagnostic.range);
  const namespace = namespaceBefore(document.lineAt(diagnostic.range.start.line).text, diagnostic.range.start.character);
  const candidates = Object.keys(operationDocs).filter((key) => operationForms(key).some((doc) =>
    isAvailableIn(doc, product) && (!namespace || hasPrefix(doc, namespace))));
  const suggestion = closestMatch(name, candidates);
  return suggestion && suggestion !== name ? createRenameFix(document, diagnostic, suggestion) : null;
}

/** @typedef {import("../document-index").WorkspaceModule} WorkspaceModule */

/**
 * The parameters of the module a `call` means, or null when it's unknown or
 * ambiguous (as the diagnostics see it).
 *
 * @param {vscode.TextDocument} document
 * @param {string} name
 * @param {readonly WorkspaceModule[]} modules - The workspace's
 * @returns {{ name: string, required: boolean }[] | null}
 */
function calledModuleArguments(document, name, modules) {
  const found = createModuleLookup(document, modules)(name);
  return found.length === 1 && found[0].params ? moduleArguments(found[0].params) : null;
}

/**
 * Replaces the name of a module no file declares with the closest one that
 * is declared (`call Deplyo` -> `Deploy`).
 *
 * @param {vscode.TextDocument} document
 * @param {vscode.Diagnostic} diagnostic - An unknown-module diagnostic; its
 *   range covers the name
 * @param {readonly WorkspaceModule[]} [modules] - The workspace's
 * @returns {vscode.CodeAction | null} Code action, or null when nothing is close
 */
function createUnknownModuleFix(document, diagnostic, modules = []) {
  const suggestion = closestModule(document.getText(diagnostic.range), listModuleNames(document, modules));
  return suggestion ? createRenameFix(document, diagnostic, suggestion) : null;
}

/**
 * Replaces a misspelt argument name with the operation's documented argument
 * (`Copy-Files(Fomr: ...)` -> `From:`) or the module's parameter it's closest
 * to.
 *
 * @param {vscode.TextDocument} document
 * @param {vscode.Diagnostic} diagnostic - An unknown-argument diagnostic; its
 *   range covers the argument name
 * @param {readonly WorkspaceModule[]} [modules] - The workspace's
 * @returns {vscode.CodeAction | null} Code action, or null when nothing is close
 */
function createUnknownArgumentFix(document, diagnostic, modules = []) {
  const context = findOperationArgumentContext(getMaskedTextBefore(document, diagnostic.range.start));
  if (!context) return null;
  const params = context.module
    ? calledModuleArguments(document, context.operation, modules)
    : operationArguments(context.operation, context.namespace);
  const name = document.getText(diagnostic.range);
  const suggestion = params && closestMatch(name, params.map((p) => p.name));
  return suggestion && suggestion !== name ? createRenameFix(document, diagnostic, suggestion) : null;
}

/**
 * Replaces an unknown `with` directive with the one it's closest to
 * (`retyr=3` -> `retry=3`).
 *
 * @param {vscode.TextDocument} document
 * @param {vscode.Diagnostic} diagnostic - An unknown-with-directive
 *   diagnostic; its range covers the directive's name
 * @returns {vscode.CodeAction | null} Code action, or null when nothing is close
 */
function createUnknownDirectiveFix(document, diagnostic) {
  const suggestion = closestMatch(document.getText(diagnostic.range), Object.values(executionDirectiveDocs).map((d) => d.name));
  return suggestion ? createRenameFix(document, diagnostic, suggestion) : null;
}

/**
 * Replaces an `executionPolicy` value with the allowed one it's closest to
 * (`onchnage` -> `onChange`). The other invalid-with-directive-value
 * diagnostics (a missing value, `retry=many`) have no fix: the value is the
 * user's to choose.
 *
 * @param {vscode.TextDocument} document
 * @param {vscode.Diagnostic} diagnostic - An invalid-with-directive-value
 *   diagnostic
 * @returns {vscode.CodeAction | null}
 */
function createDirectiveValueFix(document, diagnostic) {
  const { start } = diagnostic.range;
  const before = document.lineAt(start.line).text.slice(0, start.character);
  if (!/\bexecutionPolicy\s*=\s*$/i.test(before.slice(-40))) return null;
  const suggestion = closestMatch(document.getText(diagnostic.range), executionDirectiveDocs.executionPolicy.values ?? []);
  return suggestion ? createRenameFix(document, diagnostic, suggestion) : null;
}

/**
 * Replaces the token of `await token;` with the closest token a
 * `with async=` block in the file starts (`await biuld;` -> `build`).
 *
 * @param {vscode.TextDocument} document
 * @param {vscode.Diagnostic} diagnostic - An unknown-await-token diagnostic;
 *   its range covers the token
 * @returns {vscode.CodeAction | null} Code action, or null when nothing is close
 */
function createAwaitTokenFix(document, diagnostic) {
  const suggestion = closestMatch(document.getText(diagnostic.range), getExecutionDirectives(document).asyncBlocks.map((b) => b.token));
  return suggestion ? createRenameFix(document, diagnostic, suggestion) : null;
}

/**
 * Adds the required arguments a call leaves out, each as an
 * empty `Name: ` to fill in: after the last argument, on lines of their own
 * when the call puts its `)` on a line of its own. Not preferred, so Fix
 * All leaves it out: the values are the user's to write.
 *
 * @param {vscode.TextDocument} document
 * @param {vscode.Diagnostic} diagnostic - A missing-required-argument
 *   diagnostic; its range covers the operation's or module's name
 * @param {readonly WorkspaceModule[]} [modules] - The workspace's
 * @returns {vscode.CodeAction | null} Code action, or null when the call
 *   can't be read (no `)` yet) or no longer misses anything
 */
function createMissingArgumentFix(document, diagnostic, modules = []) {
  // The call's lines -- from the operation's line, as far as a statement
  // goes -- masked twice: for brackets and argument names (strings and
  // comments blanked), and for where the last argument ends (comments only).
  // Both start from the cached scan state at that line, so a lightbulb
  // request doesn't rescan the whole document, and in a text template see
  // only the code (`codeView`). Offsets below are relative to `base`, the
  // start of the operation's line.
  const firstLine = diagnostic.range.start.line;
  const windowEnd = Math.min(document.lineCount - 1, firstLine + MASKED_CONTEXT_MAX_LINES);
  const base = document.offsetAt(new vscode.Position(firstLine, 0));
  const text = document.getText(new vscode.Range(firstLine, 0, windowEnd, document.lineAt(windowEnd).text.length));
  const { code: codeState, tags } = getLineStartScanState(document, firstLine);
  const lines = text.split("\n").map((line) => codeView(line, tags));
  const commentState = { ...codeState };
  /** @type {boolean[]} Per line, whether it ends inside a block comment that goes on */
  const endsInComment = [];
  const masked = lines.map((line) => {
    const lineMasked = maskNonCodeSpans(line, codeState);
    endsInComment.push(codeState.inBlockComment);
    return lineMasked;
  }).join("\n");
  const withStrings = lines.map((line) => maskComments(line, commentState)).join("\n");

  const nameStart = document.offsetAt(diagnostic.range.start) - base;
  const nameEnd = document.offsetAt(diagnostic.range.end) - base;
  const name = text.slice(nameStart, nameEnd);
  const isModule = /\bcall\s+$/i.test(masked.slice(0, nameStart));
  const params = isModule ? calledModuleArguments(document, name, modules) : undefined;
  const open = /^\s*\(/.exec(masked.slice(nameEnd))?.[0].length;
  // `call Module;` has no parentheses to add them in, so it gets its own.
  if (!open && !(isModule && /^\s*;/.test(masked.slice(nameEnd)))) return null;
  const namespace = namespaceBefore(masked, nameStart) ?? null;
  const call = open ? parseCallArguments(masked, text, nameEnd + open - 1) : { close: nameEnd, named: [], positional: false };
  const missing = call && findArgumentProblems(name, namespace, call, params)?.missing;
  if (!call || !missing?.length) return null;

  // Insert after the last argument: when the `)` is on a later line, on new
  // lines indented like it (after any comment ending its line, with the `,`
  // before that comment); else -- or when a block comment opened on that line
  // goes on, which new lines would land in -- on the same line.
  const inside = withStrings.slice(nameEnd + (open ?? 0), call.close).trimEnd();
  const lastEnd = nameEnd + (open ?? 0) + inside.length;
  const lastLine = document.positionAt(base + lastEnd).line;
  const comma = inside.endsWith(",");
  const added = missing.map((argument) => `${argument}: `);
  /** @type {[number, string][]} */
  const inserts = [];
  if (!open) {
    inserts.push([lastEnd, `(${added.join(", ")})`]);
  } else if (!inside.trim()) {
    inserts.push([lastEnd, added.join(", ")]);
  } else if (text.slice(lastEnd, call.close).includes("\n") && !endsInComment[lastLine - firstLine]) {
    const eol = document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n";
    const indent = /^[ \t]*/.exec(document.lineAt(lastLine).text)?.[0] ?? "";
    if (!comma) inserts.push([lastEnd, ","]);
    inserts.push([document.offsetAt(document.lineAt(lastLine).range.end) - base, `${eol}${indent}${added.join(`,${eol}${indent}`)}`]);
  } else {
    inserts.push([lastEnd, `${comma ? " " : ", "}${added.join(", ")}`]);
  }

  const title = `Add missing argument${missing.length === 1 ? "" : "s"} ${missing.map((m) => `'${m}'`).join(", ")}`;
  const action = createQuickFix(title, diagnostic, (edit) => {
    for (const [offset, insertText] of inserts) edit.insert(document.uri, document.positionAt(base + offset), insertText);
  });
  action.isPreferred = false;
  return action;
}

/**
 * The parameter list of a module that accepts `call`'s arguments: each named
 * one under its name (`Name => $x` as an `out` parameter), and each
 * positional one under the name of the variable passed, or else, or when that
 * name is taken, `Argument1`, `Argument2`... The sigil is the one the value is written with.
 *
 * @param {string} maskedText - Strings and comments blanked
 * @param {string} text - The same text, unmasked
 * @param {number} open - The offset of the call's `(`
 * @returns {string[] | null} Null when the call isn't closed
 */
function parametersForCall(maskedText, text, open) {
  const list = findTopLevelCommas(maskedText, [open], OPERATION_ARGUMENT_NESTING)?.get(open);
  if (!list) return null;
  /** @type {{ name: string | undefined, value: string, isOutput: boolean }[]} */
  const given = [];
  let start = open + 1;
  for (const end of [...list.commas, list.close]) {
    const segment = maskedText.slice(start, end);
    const isBlank = !segment.trim() && !hasArgumentText(text, start, end);
    start = end + 1;
    if (isBlank) continue;
    const label = ARGUMENT_NAME_REGEX.exec(segment);
    given.push({ name: label?.[2], value: segment.slice(label?.[0].length ?? 0).trim(), isOutput: Boolean(label?.[0].endsWith("=>")) });
  }

  // Names are compared in lower case. The named arguments' come first: a
  // positional one can go by any other.
  const named = new Set(given.flatMap((a) => (a.name ? [a.name.toLowerCase()] : [])));
  const used = new Set();
  /** @type {string[]} */
  const params = [];
  for (const [index, { name: givenName, value, isOutput }] of given.entries()) {
    const isTaken = (/** @type {string} */ s) => used.has(s.toLowerCase()) || (!givenName && named.has(s.toLowerCase()));
    let name = givenName ?? /^[$@%]([A-Za-z][\w-]*)$/.exec(value)?.[1] ?? `Argument${index + 1}`;
    if (isTaken(name)) {
      if (givenName) continue; // the same argument twice
      for (let n = index + 1; isTaken(name); n++) name = `Argument${n}`;
    }
    used.add(name.toLowerCase());
    params.push(`${isOutput ? "out " : ""}${/^[@%]/.exec(value)?.[0] ?? "$"}${name}`);
  }
  return params;
}

/**
 * The line to declare a module above, for a call on `callLine`: the start of
 * the top-level statement (or module) the call is in, so that the module
 * isn't declared inside a block, with the comment right above it. The comment
 * the script begins with stays first: it describes the script, or is an
 * `##AH:` line, which only counts there.
 *
 * @param {string[]} lines - The script's lines
 * @param {string[]} maskedLines - The same, with strings and comments blanked
 * @param {number} callLine
 * @returns {number}
 */
function moduleInsertionLine(lines, maskedLines, callLine) {
  let statement = 0;
  let depth = 0;
  // What the code before a line ends with: a statement starts after a `;` or
  // a `}`, but `else` goes on with the `if` before it.
  let last = ";";
  for (let line = 0; line <= callLine; line++) {
    const code = blankBracedVariables(maskedLines[line]).trim();
    if (!code) continue;
    if (depth === 0 && /[;}]/.test(last) && !/^(?:[{})\]]|else\b|catch\b)/i.test(code)) statement = line;
    for (const ch of code) {
      if (/[{([]/.test(ch)) depth++;
      else if (/[})\]]/.test(ch) && depth > 0) depth--;
    }
    last = code[code.length - 1];
  }
  let insertion = statement;
  while (insertion > 0 && !maskedLines[insertion - 1].trim() && lines[insertion - 1].trim() && !/^\s*#endregion\b/i.test(lines[insertion - 1])) insertion--;
  return insertion === 0 ? statement : insertion;
}

/**
 * Declares the module that the `call` at `position` names and no file in the
 * workspace declares, with the call's arguments as its parameters, above the
 * statement the call is in, and puts the cursor in its body. Not for a module
 * with a named raft, and not in a text template, whose code is between the
 * text it writes.
 *
 * This has no diagnostic to go by: a module that isn't found may well be on
 * the server.
 *
 * @param {vscode.TextDocument} document
 * @param {vscode.Position} position
 * @param {import("../document-index").ListKnownModules} listKnownModules
 * @returns {vscode.CodeAction | null}
 */
function createDeclareModuleAction(document, position, listKnownModules) {
  const target = getModuleNameAt(document, position);
  if (!target || target.isDeclaration || mayUseTemplateTags(document.getText())) return null;
  const known = listKnownModules();
  if (!known || createModuleLookup(document, known)(target.name).length > 0) return null;

  const text = document.getText();
  const state = createCodeScanState();
  const maskedLines = text.split("\n").map((line) => maskNonCodeSpans(line, state));
  const masked = maskedLines.join("\n");
  const start = document.offsetAt(target.range.start);
  const call = findModuleCalls(masked).find((c) => c.start === start);
  if (!call) return null;
  const params = call.bare ? [] : call.open === -1 ? null : parametersForCall(masked, text, call.open);
  if (!params) return null;

  const line = moduleInsertionLine(text.split("\n"), maskedLines, target.range.start.line);
  const eol = document.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n";
  const list = params.length ? `<${params.join(", ")}>` : "";
  // A comment right above would read as the new module's own (see hover).
  const gap = line > 0 && document.lineAt(line - 1).text.trim() ? eol : "";
  const action = new vscode.CodeAction(`Create module '${target.name}'`, vscode.CodeActionKind.QuickFix);
  action.edit = new vscode.WorkspaceEdit();
  // A snippet, to leave the cursor in the module's body: after a plain insert
  // it would end up behind the `}`. VS Code turns the tab into the file's own
  // indentation. The parameters' `$` would start a snippet variable.
  const header = `module ${target.name}${list}`.replace(/[\\$}]/g, "\\$&");
  const snippet = new vscode.SnippetString(`${gap}${header}${eol}{${eol}\t$0${eol}}${eol}${eol}`);
  action.edit.set(document.uri, [vscode.SnippetTextEdit.insert(new vscode.Position(line, 0), snippet)]);
  action.isPreferred = false;
  return action;
}

const REFRESH_DIAGNOSTICS_COMMAND = "otterscript.refreshDiagnostics";
/** Internal command behind the "Turn off '<code>'" quick fix; not in the palette. */
const DISABLE_DIAGNOSTIC_RULE_COMMAND = "otterscript.disableDiagnosticRule";

/**
 * Registers the quick fixes, Fix All and their commands.
 *
 * @param {import("../helpers").Settings} settings - Live settings, updated in
 *   place by the settings listener in extension.js
 * @param {vscode.DiagnosticCollection} diagnostics - This extension's diagnostics
 * @param {(document: vscode.TextDocument) => void} runDiagnostics - Re-checks a
 *   document now (cancelling any pending debounced run)
 * @param {import("../document-index").ListKnownModules} [listKnownModules] -
 *   The workspace's modules (default: none)
 * @returns {vscode.Disposable[]}
 */
function registerCodeActions(settings, diagnostics, runDiagnostics, listKnownModules = () => []) {
  // ============================================================
  // FIX DISPATCH TABLE
  // ============================================================
  // Single source of truth for all quick-fix factories.
  // Add a new entry here to expose a fix in both the lightbulb
  // menu (provideCodeActions) and the "Fix All" command.

  /** @type {Record<string, (doc: vscode.TextDocument, diag: vscode.Diagnostic) => vscode.CodeAction | null>} */
  const FIX_FACTORIES = Object.freeze({
    "missing-dollar":          createMissingDollarFix,
    "invalid-operator":        createInvalidOperatorFix,
    "assignment-in-condition": createAssignmentInConditionFix,
    "incorrect-for-usage":     createForToForeachFix,
    "unknown-namespace":       createUnknownNamespaceFix,
    "unknown-scalar-function": (document, diagnostic) => createUnknownFunctionFix(document, diagnostic, settings.product),
    "unknown-vector-function": (document, diagnostic) => createUnknownFunctionFix(document, diagnostic, settings.product),
    "unknown-map-function":    (document, diagnostic) => createUnknownFunctionFix(document, diagnostic, settings.product),
    "unknown-operation":       (document, diagnostic) => createUnknownOperationFix(document, diagnostic, settings.product),
    "unknown-module":          (document, diagnostic) => createUnknownModuleFix(document, diagnostic, listKnownModules() ?? []),
    "unknown-argument":        (document, diagnostic) => createUnknownArgumentFix(document, diagnostic, listKnownModules() ?? []),
    "missing-required-argument": (document, diagnostic) => createMissingArgumentFix(document, diagnostic, listKnownModules() ?? []),
    "unknown-with-directive":  createUnknownDirectiveFix,
    "invalid-with-directive-value": createDirectiveValueFix,
    "unknown-await-token":     createAwaitTokenFix,
    "template-end-keyword":    createTemplateEndFix,
    "template-json-syntax":    createTemplateJsonFix,
    "adaptivecard-version-too-low": (document, diagnostic) =>
      createCardVersionFix(document, diagnostic, { maxVersion: settings.adaptiveCardMaxVersion }),
    "adaptivecard-invalid-value":   createInvalidValueFix,
    "adaptivecard-templating-keyword": createTemplatingKeywordFix,
    "adaptivecard-content-type":    createContentTypeFix,
    "adaptivecard-unknown-target":  createToggleTargetFix,
  });

  // ============================================================
  // QUICK FIX CODE ACTION PROVIDER
  // ============================================================
  // Provides lightbulb (💡) quick-fix actions for selected
  // diagnostics emitted by this extension.

  const codeActionsProvider = vscode.languages.registerCodeActionsProvider(
      "otterscript",
      {
        provideCodeActions(document, range, codeActionContext) {
          /** @type {vscode.CodeAction[]} */
          const actions = [];
          /** @param {vscode.CodeAction | null | undefined} fix - Offered, and the file re-checked once it's applied */
          const offer = (fix) => {
            if (!fix) return;
            fix.command = {
              command: REFRESH_DIAGNOSTICS_COMMAND,
              title: "Refresh OtterScript diagnostics",
              arguments: [document.uri]
            };
            actions.push(fix);
          };

          for (const diagnostic of codeActionContext.diagnostics) {
            if (diagnostic.source !== "OtterScript") continue;

            const factory = lookupOwn(FIX_FACTORIES, getDiagnosticCode(diagnostic));
            offer(factory?.(document, diagnostic));
          }
          offer(createDeclareModuleAction(document, range.start, listKnownModules));

          // -- One "Turn off '<code>'" action per distinct code under the
          //    cursor, listed after the real fixes. Writes to the workspace
          //    settings when a folder is open, otherwise to user settings.
          const scope = vscode.workspace.workspaceFolders?.length ? "workspace" : "user";
          const offeredCodes = new Set();
          for (const diagnostic of codeActionContext.diagnostics) {
            if (diagnostic.source !== "OtterScript") continue;
            const code = getDiagnosticCode(diagnostic);
            if (!DIAGNOSTIC_CODES.includes(code) || offeredCodes.has(code)) continue;
            offeredCodes.add(code);

            const action = new vscode.CodeAction(
              `Turn off '${code}' diagnostics in ${scope} settings`,
              vscode.CodeActionKind.QuickFix
            );
            action.diagnostics = [diagnostic];
            action.command = {
              command: DISABLE_DIAGNOSTIC_RULE_COMMAND,
              title: action.title,
              arguments: [code]
            };
            actions.push(action);
          }

          return actions;
        }
      },
      {
        providedCodeActionKinds: [vscode.CodeActionKind.QuickFix]
      }
  );

  // ============================================================
  // FIX ALL
  // ============================================================

  /**
   * One edit with every auto-applicable fix for the document's diagnostics:
   * each preferred fix (see the comment in the loop). Re-runs the checks
   * first: the published diagnostics lag 400 ms behind typing, and a fix
   * built from a stale range would edit the wrong place.
   *
   * @see FIX_FACTORIES - the diagnostic-code -> fix-factory dispatch table
   * @param {vscode.TextDocument} document
   * @returns {{ edit: vscode.WorkspaceEdit, fixable: number, fixed: number }}
   *   `fixable`: diagnostics with a fix factory; `fixed`: how many of them
   *   `edit` fixes
   */
  function buildFixAllEdit(document) {
    runDiagnostics(document);
    const fixableDiagnostics = (diagnostics.get(document.uri) ?? [])
      .filter((d) => Object.hasOwn(FIX_FACTORIES, getDiagnosticCode(d)));

    // -- Sort from end to start to avoid position shifts
    const sorted = [...fixableDiagnostics].sort((a, b) => b.range.start.compareTo(a.range.start));
    const edit = new vscode.WorkspaceEdit();
    // Several diagnostics can share one fix (e.g. every version-too-low in
    // a card raises the same "version" value); applying an identical edit
    // twice would be rejected as overlapping, so each is added once.
    const addedEdits = new Set();
    let fixed = 0;

    for (const diagnostic of sorted) {
      const factory = lookupOwn(FIX_FACTORIES, getDiagnosticCode(diagnostic));
      const action = factory?.(document, diagnostic) ?? null;

      // A fix that isn't preferred is left to the user: it guesses a name
      // that's merely close, needs values only the user knows (missing
      // arguments), or trades this problem for another (a card version
      // above the host's maximum).
      if (!action?.edit || action.isPreferred === false) continue;

      // -- Copy the action's edits into the combined edit. entries() yields
      // TextEdits; an insert is a TextEdit with an empty range, so replace()
      // reproduces inserts and replacements alike.
      let hasEdits = false;
      for (const [uri, uriEdits] of action.edit.entries()) {
        if (uriEdits.length) hasEdits = true;
        for (const { range, newText } of uriEdits) {
          const key = `${uri.toString()}:${document.offsetAt(range.start)}:${document.offsetAt(range.end)}:${newText}`;
          if (addedEdits.has(key)) continue;
          addedEdits.add(key);
          edit.replace(uri, range, newText);
        }
      }
      if (hasEdits) fixed++;
    }
    return { edit, fixable: fixableDiagnostics.length, fixed };
  }

  /**
   * The Fix All command: applies {@link buildFixAllEdit}'s edit as one undo
   * step and says how many issues it fixed.
   *
   * Triggered by: Command Palette, the editor context menu, or Ctrl+Shift+Alt+F
   */
  const fixAllCommand = vscode.commands.registerCommand(
    "otterscript.fixAll",
    async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.document.languageId !== "otterscript") return;

      const document = editor.document;
      const { edit, fixable, fixed } = buildFixAllEdit(document);

      /** @param {string} msg */
      const report = (msg) => {
        vscode.window.showInformationMessage(msg);
        log.info(msg);
      };
      if (fixable === 0) {
        report(`No fixable OtterScript issues found in ${document.fileName}`);
        return;
      }
      // -- Every fix may have been skipped (none preferred, or no edit);
      // say so rather than doing nothing silently.
      if (fixed === 0) {
        report(`No issues in ${document.fileName} can be fixed automatically; see the lightbulb for the remaining fixes`);
        return;
      }
      await vscode.workspace.applyEdit(edit);
      runDiagnostics(document);
      report(`Fixed ${fixed} issue(s) in ${document.fileName}`);
    }
  );

  /**
   * The same fixes as the Fix All command, as a `source.fixAll.otterscript`
   * code action: what `"editor.codeActionsOnSave": { "source.fixAll": "explicit" }`
   * runs on save, and what Source Action... lists. Computed only when asked
   * for that kind, not for every lightbulb.
   */
  const FIX_ALL_KIND = vscode.CodeActionKind.SourceFixAll.append("otterscript");
  const fixAllProvider = vscode.languages.registerCodeActionsProvider(
    "otterscript",
    {
      provideCodeActions(document, _range, codeActionContext) {
        if (!codeActionContext.only?.intersects(FIX_ALL_KIND)) return [];
        const { edit, fixed } = buildFixAllEdit(document);
        if (fixed === 0) return [];
        const action = new vscode.CodeAction("Fix all auto-fixable OtterScript issues", FIX_ALL_KIND);
        action.edit = edit;
        return [action];
      },
    },
    { providedCodeActionKinds: [FIX_ALL_KIND] }
  );

  /**
   * Sets one diagnostic code to "off" in `otterscript.diagnostics.rules`,
   * keeping the other rules already at that settings level. The
   * settings listener in extension.js then refreshes every open file.
   */
  const disableDiagnosticRuleCommand = vscode.commands.registerCommand(
    DISABLE_DIAGNOSTIC_RULE_COMMAND,
    async (code) => {
      if (typeof code !== "string" || !DIAGNOSTIC_CODES.includes(code)) return;

      const config = vscode.workspace.getConfiguration("otterscript");
      const useWorkspace = Boolean(vscode.workspace.workspaceFolders?.length);
      const target = useWorkspace ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
      const inspected = config.inspect("diagnostics.rules");
      const current = (useWorkspace ? inspected?.workspaceValue : inspected?.globalValue) ?? {};

      await config.update("diagnostics.rules", { ...current, [code]: "off" }, target);
      log.info(`Turned off '${code}' diagnostics in ${useWorkspace ? "workspace" : "user"} settings`);
    }
  );

  const refreshDiagnosticsCommand = vscode.commands.registerCommand(
    REFRESH_DIAGNOSTICS_COMMAND,
    (uri) => {
      // Only an open document has diagnostics (they're cleared on close).
      const document = uri && vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === uri.toString());
      if (document?.languageId === "otterscript") runDiagnostics(document);
    }
  );

  return [codeActionsProvider, fixAllProvider, fixAllCommand, disableDiagnosticRuleCommand, refreshDiagnosticsCommand];
}

module.exports = {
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
};
