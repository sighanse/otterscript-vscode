// @ts-check
/**
 * @fileoverview Format Document and Format Selection: corrects the
 * indentation of a script. Nothing after a line's indentation changes, and
 * lines that start inside a string are left alone, as their spaces are part
 * of it.
 */

const vscode = require("vscode");
const { log } = require("../helpers");
const { getLineStartScanState } = require("../document-index");
const { blankBracedVariables, maskComments, maskNonCodeSpans, mayUseTemplateTags } = require("../scanner");

/** The closing bracket of each opening one. */
const CLOSERS = Object.freeze({ "{": "}", "(": ")", "[": "]" });

/**
 * An opening bracket still open: what closes it, the new indentation of the
 * line it's on (`indent`) and how far that line moved (`shift`). When `hanging`
 * -- always for a block, for `(` and `[` when nothing follows on the line --
 * the lines inside are indented one step from it; else they keep their
 * distance to it, as arguments aligned with the first one do. In a hanging
 * `(` or `[`, `item` is how far the line the current argument starts on
 * moved, null when the next line starts a new one.
 *
 * @typedef {{ closer: string, indent: number, shift: number, hanging: boolean, item: number | null }} OpenBracket
 */

/**
 * The width of a line's indentation in columns, a tab reaching to the next
 * multiple of `tabSize`.
 *
 * @param {string} whitespace
 * @param {number} tabSize
 * @returns {number}
 */
function indentWidth(whitespace, tabSize) {
  let width = 0;
  for (const ch of whitespace) width += ch === "\t" ? tabSize - (width % tabSize) : 1;
  return width;
}

/**
 * The new indentation of every line of a script, in columns, or null for a
 * line to leave alone (it starts inside a string). A blank line has none.
 *
 * Each block, and each bracket with nothing after it on its line, indents the
 * lines inside one step from the line it's on, and its closing bracket goes
 * back to that line's indentation. A statement's further lines keep their
 * distance to its first one, so a condition or argument list aligned by hand
 * stays aligned.
 *
 * @param {string[]} lines
 * @param {import("../scanner").CodeScanState} state - The scan state before
 *   the first line; changed in place
 * @param {number} tabSize
 * @returns {(number | null)[] | null} Null when the brackets don't match, as
 *   the structure is then unknown
 */
function computeIndentation(lines, state, tabSize) {
  /** @type {OpenBracket[]} */
  const open = [];
  // The line the current statement starts on: its new indentation, how far it
  // moved, and how many brackets were open there. Null between statements.
  /** @type {{ indent: number, shift: number, depth: number } | null} */
  let statement = null;
  // How far the line a block comment starts on moved, for its further lines.
  let commentShift = 0;

  /** @type {(number | null)[]} */
  const result = [];
  for (const text of lines) {
    const startsInString = state.inString || state.swimDelimiter !== null;
    const startsInComment = state.inBlockComment;
    const written = maskComments(text, { ...state });
    const code = blankBracedVariables(maskNonCodeSpans(text, state));
    const body = text.trimStart();
    const old = indentWidth(text.slice(0, text.length - body.length), tabSize);
    // The first character that isn't a comment's; undefined for a line with
    // nothing else, which goes where a new statement would.
    const first = written.trimStart()[0];

    const top = open.at(-1);
    let indent;
    if (startsInString) {
      // The line stays put; this is what its own brackets count from.
      indent = statement?.indent ?? (top ? top.indent + tabSize : 0);
    } else if (startsInComment) {
      indent = old + commentShift;
    } else if (top && first === top.closer && top.hanging) {
      indent = top.indent;
    } else if (statement && statement.depth === open.length && first !== undefined) {
      // A further line of a statement; its block's `{` goes under its start.
      indent = first === "{" ? statement.indent : old + statement.shift;
    } else if (!top) {
      indent = 0;
    } else if (!top.hanging) {
      indent = old + top.shift;
    } else {
      indent = top.item === null || first === undefined ? top.indent + tabSize : old + top.item;
    }
    indent = Math.max(0, indent);
    const shift = startsInString ? 0 : indent - old;
    if (!startsInComment) commentShift = shift;
    result.push(startsInString ? null : body === "" ? 0 : indent);

    for (let i = 0; i < code.length; i++) {
      const ch = code[i];
      if (ch === " " || ch === "\t") continue;
      if (ch === "}" || ch === ")" || ch === "]") {
        if (open.pop()?.closer !== ch) return null;
        if (ch === "}") statement = null;
      } else if (ch === ";") {
        if (open.length === 0 || open.at(-1)?.closer === "}") statement = null;
      } else {
        statement ??= { indent, shift, depth: open.length };
        if (ch !== "{" && ch !== "(" && ch !== "[") continue;
        const from = ch === "{" ? statement : { indent, shift };
        open.push({
          closer: CLOSERS[ch],
          indent: from.indent,
          shift: from.shift,
          hanging: ch === "{" || written.slice(i + 1).trim() === "",
          item: null,
        });
        if (ch === "{") statement = null;
      }
    }

    // Whether the next line starts a new argument: after a `,` or the `(`.
    const last = written.trimEnd().at(-1);
    const inside = open.at(-1);
    if (inside && inside.closer !== "}" && last !== undefined) {
      if (last === "," || last === "(" || last === "[") inside.item = null;
      else inside.item ??= shift;
    }
  }
  return open.length === 0 ? result : null;
}

/**
 * The edits that correct the indentation of a script's lines: only the
 * whitespace a line starts with changes, and a blank line loses its own. None
 * for what may be a text template, whose spaces are part of what it writes, or for a
 * script whose brackets don't match.
 *
 * @param {vscode.TextDocument} document
 * @param {vscode.FormattingOptions} options - The editor's tab settings
 * @param {vscode.Range} [range] - Only the lines it touches (default: all)
 * @returns {vscode.TextEdit[]}
 */
function computeFormattingEdits(document, options, range) {
  if (mayUseTemplateTags(document.getText())) return [];
  const { code } = getLineStartScanState(document, 0);

  /** @type {string[]} */
  const lines = [];
  for (let line = 0; line < document.lineCount; line++) lines.push(document.lineAt(line).text);
  const indentation = computeIndentation(lines, code, options.tabSize);
  if (!indentation) {
    log.info(`Not formatted: the brackets in ${vscode.workspace.asRelativePath(document.uri)} don't match`);
    return [];
  }

  const firstLine = range ? range.start.line : 0;
  // A selection of whole lines ends at the start of the line after them.
  const lastLine = range
    ? range.end.line - (range.end.character === 0 && range.end.line > range.start.line ? 1 : 0)
    : lines.length - 1;
  /** @type {vscode.TextEdit[]} */
  const edits = [];
  for (let line = firstLine; line <= lastLine; line++) {
    const width = indentation[line];
    if (width === null) continue;
    const old = lines[line].slice(0, lines[line].length - lines[line].trimStart().length);
    const tabs = options.insertSpaces ? 0 : Math.floor(width / options.tabSize);
    const indent = "\t".repeat(tabs) + " ".repeat(width - tabs * options.tabSize);
    if (indent !== old) edits.push(vscode.TextEdit.replace(new vscode.Range(line, 0, line, old.length), indent));
  }
  return edits;
}

/**
 * Registers Format Document and Format Selection.
 *
 * @param {import("../helpers").Settings} settings - Live settings, updated in
 *   place by the settings listener in extension.js
 * @returns {vscode.Disposable[]}
 */
function registerFormatting(settings) {
  return [
    vscode.languages.registerDocumentFormattingEditProvider("otterscript", {
      provideDocumentFormattingEdits: (document, options) =>
        settings.formattingEnabled ? computeFormattingEdits(document, options) : [],
    }),
    vscode.languages.registerDocumentRangeFormattingEditProvider("otterscript", {
      provideDocumentRangeFormattingEdits: (document, range, options) =>
        settings.formattingEnabled ? computeFormattingEdits(document, options, range) : [],
    }),
  ];
}

module.exports = { computeFormattingEdits, registerFormatting };
