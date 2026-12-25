// @ts-check
/**
 * @fileoverview A minimal `vscode.TextDocument` stand-in shared by the unit
 * tests: enough for the providers, diagnostics and quick fixes under test.
 *
 * Every document gets its own URI unless one is given. The helpers cache
 * per-document results keyed by URI and version, so two test documents
 * sharing a URI (and version) would see each other's cached results.
 */

const { Position, Range } = require("../vscode-stub");

let nextDocumentId = 0;

/**
 * @param {string} text
 * @param {{ uri?: string, languageId?: string, version?: number }} [options] -
 *   `uri` defaults to a fresh `file:///test-<n>.otter`; `languageId` to
 *   `"otterscript"`; `version` to 1
 * @returns {any} Typed loosely so tests can pass it where a TextDocument is expected
 */
function makeDocument(text, options = {}) {
  const {
    uri = `file:///test-${nextDocumentId++}.otter`,
    languageId = "otterscript",
    version = 1,
  } = options;
  const lines = text.split("\n");
  let lineStart = 0;
  const lineStarts = lines.map((line) => {
    const start = lineStart;
    lineStart += line.length + 1; // +1 for the '\n'
    return start;
  });

  /** @param {{ line: number, character: number }} position */
  const offsetAt = (position) => lineStarts[position.line] + position.character;
  /** @param {number} offset */
  const positionAt = (offset) => {
    // A binary search, as in VS Code: a walk over the lines would make a check
    // that reports a problem on every line look quadratic.
    const wanted = Math.max(0, offset);
    let line = 0;
    let after = lines.length;
    while (after - line > 1) {
      const middle = (line + after) >> 1;
      if (lineStarts[middle] <= wanted) line = middle;
      else after = middle;
    }
    return new Position(line, wanted - lineStarts[line]);
  };

  return {
    uri: { toString: () => uri, fsPath: uri.replace(/^file:\/\//, ""), scheme: uri.split(":")[0] },
    languageId,
    version,
    lineCount: lines.length,
    eol: 1, // EndOfLine.LF
    offsetAt,
    positionAt,
    /** @param {{ start: { line: number, character: number }, end: { line: number, character: number } }} [range] */
    getText: (range) => (range ? text.slice(offsetAt(range.start), offsetAt(range.end)) : text),
    /** @param {number} i */
    lineAt: (i) => ({ text: lines[i], range: new Range(new Position(i, 0), new Position(i, lines[i].length)) }),
    /**
     * Like VS Code's: the match of `regex` on the position's line that
     * contains the position (touching either end counts).
     *
     * @param {{ line: number, character: number }} position
     * @param {RegExp} regex
     * @returns {any} A stub Range, or undefined
     */
    getWordRangeAtPosition: (position, regex) => {
      const global = new RegExp(regex.source, regex.flags.includes("g") ? regex.flags : regex.flags + "g");
      for (const m of lines[position.line].matchAll(global)) {
        const start = /** @type {number} */ (m.index);
        if (start <= position.character && position.character <= start + m[0].length) {
          return new Range(new Position(position.line, start), new Position(position.line, start + m[0].length));
        }
      }
      return undefined;
    },
  };
}

module.exports = { makeDocument };
