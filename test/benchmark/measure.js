// @ts-check
/**
 * @fileoverview Times one copy of `src/` on fixed documents, for
 * benchmark.js, which runs this file in a process of its own per copy: two
 * copies in one process would share the caches and the compiled code of the
 * `vscode` stub, and the second would look faster.
 *
 * Usage: node test/benchmark/measure.js <folder of the copy's src/>
 * Prints the times as JSON: `{ "<case>": <milliseconds> }`.
 */

require("../vscode-stub");

const { readFileSync } = require("node:fs");
const path = require("node:path");

const stub = require("../vscode-stub");
const { makeDocument } = require("../unit/fake-document");
const { captureRegistrations } = require("../unit/fake-workspace");

/** How long each document is, about: a very large script, so times are well above the clock's noise. */
const LENGTH = 100_000;

/** How long a case is repeated before its time counts, so the compiled code is what's timed. */
const WARM_UP_MS = 150;

/** How long a case is repeated for its time, the fastest run. */
const MEASURE_MS = 250;

/**
 * A text repeated to about {@link LENGTH}.
 *
 * @param {string} text
 * @returns {string}
 */
function repeated(text) {
  return `${text}\n`.repeat(Math.ceil(LENGTH / (text.length + 1)));
}

/**
 * One of the sample files in test/, repeated.
 *
 * @param {string} name
 * @returns {string}
 */
function sample(name) {
  return repeated(readFileSync(path.join(__dirname, "..", name), "utf8"));
}

/** The documents, by name: what users write, and what costs the checks most. */
const DOCUMENTS = {
  script: sample("sample-valid.otter"),
  "script with problems": sample("sample.otter"),
  template: sample("sample-template-valid.otter"),
  "modules and calls": Array.from({ length: 800 }, (_, i) =>
    `module Deploy${i}<$Name, $Count = 1>\n{\n    Log-Information "$Name: $Count";\n}\ncall Deploy${i}(Name: a, Count: 2);\n`).join(""),
};

/**
 * What is timed on each document, by name. A feature the copy doesn't have
 * is left out, so a new one can be compared from its second version on.
 *
 * @param {string} src - The copy's `src/`
 * @returns {Record<string, (document: any) => unknown>}
 */
function operations(src) {
  const { updateDiagnostics } = require(path.join(src, "diagnostics.js"));
  const { activate } = require(path.join(src, "extension.js"));
  const { providers } = captureRegistrations(() => activate({
    extension: { packageJSON: { displayName: "OtterScript", version: "0.0.0" } },
    subscriptions: [],
  }));
  const [folding] = providers.FoldingRangeProvider;
  const [symbols] = providers.DocumentSymbolProvider;
  const [formatting] = providers.DocumentFormattingEditProvider ?? [];
  /** @param {any} document */
  const end = (document) => new stub.Position(document.lineCount - 1, 0);
  return {
    check: (document) => updateDiagnostics(document, { set: () => {} }, {}),
    "outline and folding": (document) => {
      folding.provideFoldingRanges(document);
      symbols.provideDocumentSymbols(document);
    },
    "completion at the end": (document) => Promise.all(providers.CompletionItemProvider.map((provider) =>
      provider.provideCompletionItems(document, end(document), undefined, { triggerKind: stub.CompletionTriggerKind.Invoke }))),
    ...(formatting && {
      format: (/** @type {any} */ document) => formatting.provideDocumentFormattingEdits(document, { tabSize: 4, insertSpaces: true }),
    }),
  };
}

/**
 * The fastest run of `operation`, in milliseconds. Every run gets a new
 * document, as the caches go by document.
 *
 * @param {(document: any) => unknown} operation
 * @param {string} text
 * @returns {Promise<number>}
 */
async function time(operation, text) {
  const started = performance.now();
  let fastest = Infinity;
  for (;;) {
    const document = makeDocument(text);
    const start = performance.now();
    await operation(document);
    const end = performance.now();
    // At least two runs, also when one takes longer than all the time there is.
    if (end - started > WARM_UP_MS || fastest < Infinity) {
      const done = fastest < Infinity && end - started > WARM_UP_MS + MEASURE_MS;
      fastest = Math.min(fastest, end - start);
      if (done) return fastest;
    }
  }
}

/**
 * Times every operation on every document and prints the times.
 *
 * @param {string} src
 * @returns {Promise<void>}
 */
async function main(src) {
  /** @type {Record<string, number>} */
  const times = {};
  for (const [operationName, operation] of Object.entries(operations(src))) {
    for (const [documentName, text] of Object.entries(DOCUMENTS)) {
      times[`${operationName}: ${documentName}`] = await time(operation, text);
    }
  }
  console.log(JSON.stringify(times));
}

main(path.resolve(process.argv[2])).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
