#!/usr/bin/env node
/**
 * update-inedo-reference.js
 *
 * Generates src/inedo-reference-data.js -- hover, completion and signature
 * data for every function and operation in Inedo's generated reference -- from
 * a snapshot of that reference, scripts/inedo-reference.json.
 *
 * The reference is published in the inedo-docs repository as one zip of HTML
 * pages per product and kind (Content/{Otter,BuildMaster}/Reference/
 * {functions,operations}.zip), generated from each product's built-in
 * components. ProGet has no such reference; its notifier variables stay
 * hand-written in src/language-data.js, whose entries always win over the
 * generated ones.
 *
 * Usage:
 *   node scripts/update-inedo-reference.js           regenerate from the snapshot
 *   node scripts/update-inedo-reference.js --fetch   download the reference and
 *                                                    rewrite the snapshot first
 *   node scripts/update-inedo-reference.js --check   exit 1 if the generated file
 *                                                    is stale (run by `npm run check`)
 *   node scripts/update-inedo-reference.js --check-links
 *                                                    exit 1 if a docs page that hover
 *                                                    links to isn't on docs.inedo.com
 *                                                    (run by hand after --fetch: it
 *                                                    requests every page)
 */

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");

const { compareNames } = require("./compare-names");
const { FETCH_TIMEOUT_MS, get, latestCommit } = require("./download");
const { runMain, updateGeneratedFile } = require("./generated-file");
const { readZip } = require("./zip");
const { NAMESPACES } = require("../src/namespaces");

/** The docs repository and branch the reference archives are read from. */
const REFERENCE_REPO = "Inedo/inedo-docs";
const REFERENCE_BRANCH = "master";
/**
 * The fewest pages one archive may yield: each has dozens (Otter's 78
 * functions are the fewest), so fewer means the page format has changed and
 * the parser needs updating -- rather than a snapshot that silently loses
 * entries.
 */
const MIN_PAGES_PER_ARCHIVE = 40;
const PRODUCTS = ["Otter", "BuildMaster"];
const SNAPSHOT_PATH = path.join(__dirname, "inedo-reference.json");
const OUTPUT_PATH = path.join(__dirname, "..", "src", "inedo-reference-data.js");
const {
  PRODUCT_LETTERS,
  docsUrl,
  functionSignature,
  operationParam,
  operationSignature,
  operationSnippet,
  referenceDocumentation,
} = require("../src/inedo-reference");

/** @typedef {import("../src/inedo-reference").ReferenceDoc} ReferenceDoc */
/** @typedef {import("../src/inedo-reference").ReferenceParam} ReferenceParam */
/** @typedef {import("../src/inedo-reference").CompactEntry} CompactEntry */
/** @typedef {import("../src/inedo-reference").ReferenceTables} ReferenceTables */

// -----------------------------------------------------------------------------
// NAMESPACE CORRECTIONS -- hand-maintained
// -----------------------------------------------------------------------------
// The reference is not a reliable source for namespaces: it prints the
// extension's *name* where a construct declares none (`InedoCore::Sleep`),
// and leaves out some that the extension source declares. The extension uses
// the namespace declared by `[ScriptNamespace]` in Inedo's source (see
// NAMESPACES in src/namespaces.js, which also lists BuildMaster's own `DB`,
// `Packages` and `System`), so:
// - a namespace that isn't a declared one (InedoCore) becomes `null`;
// - the operations below, which the reference prints without a namespace but
//   whose github.com/Inedo/inedox-* source declares one, get that namespace.

/** @type {Record<string, string>} */
const NAMESPACE_OVERRIDES = {
  "Collect-DebianPackages": "Linux",
  "Collect-RpmPackages": "Linux",
  "SHCall": "Linux",
  "SHEnsure": "Linux",
  "SHEnsure2": "Linux",
  "SHExec": "Linux",
  "SHVerify2": "Linux",
  "PYCall": "Python",
  "PYEnsure": "Python",
  "PYExec": "Python",
  "PYVerify": "Python",
  "Collect-DscModules": "PowerShell",
  "Collect-PsModules": "PowerShell",
  "PSVerify": "PowerShell",
  "PSVerify1": "PowerShell",
  "Set-FileAttributes": "Files",
  "Transfer-Files": "Files",
  "Sign-Exe": "Windows",
};

// -----------------------------------------------------------------------------
// FETCH: zip archives -> snapshot
// -----------------------------------------------------------------------------

/**
 * @param {string} s
 * @returns {string} `s` with the HTML entities the reference uses decoded
 */
const decodeEntities = (s) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

/**
 * @param {string} html
 * @returns {string} The text of `html`, whitespace collapsed
 */
const plainText = (html) => decodeEntities(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

/**
 * @typedef {{ name: string, required: boolean, description?: string, format?: string }} RefParam
 * `pages`: each product's page, as a path under its reference on
 * docs.inedo.com (see `docsUrl` in src/inedo-reference.js).
 *
 * @typedef {{
 *   kind: "function" | "operation",
 *   name: string,
 *   products: string[],
 *   pages: Record<string, string>,
 *   usage: string,
 *   description: string,
 *   params: RefParam[]
 * }} RefEntry
 *
 * What scripts/inedo-reference.json holds; `source` is where it came from.
 * @typedef {{ source: string, entries: RefEntry[] }} Snapshot
 */

/**
 * One reference page as a snapshot entry.
 *
 * @param {"function" | "operation"} kind
 * @param {string} product
 * @param {string} filePath
 * @param {string} html
 * @returns {RefEntry | null}
 */
function parsePage(kind, product, filePath, html) {
  const usageHtml = /Script usage:<\/h4>\s*<pre><code>([\s\S]*?)<\/code><\/pre>/.exec(html)?.[1];
  if (!usageHtml) return null;
  const usage = decodeEntities(usageHtml).replace(/\r\n/g, "\n").trim();
  const afterNotice = html.split("</section>")[1] ?? html;
  const description = plainText(/<p>([\s\S]*?)<\/p>/.exec(afterNotice)?.[1] ?? "");
  const rows = [...html.matchAll(/<tr>([\s\S]*?)<\/tr>/g)]
    .map((r) => [...r[1].matchAll(/<td>([\s\S]*?)<\/td>/g)].map((c) => c[1]))
    .filter((cells) => cells.length > 0);

  /** @type {RefParam[]} */
  let params;
  let name;
  if (kind === "function") {
    name = (/title:\s*"([^"]+)"/.exec(html)?.[1] ?? "").trim();
    params = rows.filter((c) => c.length >= 2).map((c) => ({
      name: plainText(c[0]).replace(/^☆\s*/, ""),
      required: c[0].includes("☆"),
      description: plainText(c[1]),
    }));
  } else {
    name = /^(?:[A-Za-z]\w*::)?([A-Za-z][\w-]*)/.exec(usage)?.[1] ?? "";
    params = rows.filter((c) => c.length >= 4).map((c) => ({
      name: plainText(c[2]),
      required: c[0].includes("☆") || /required/i.test(plainText(c[3])),
      description: plainText(c[0]).replace(/^☆\s*/, "").replace(/\s*\(default\)$/, ""),
      format: plainText(c[1]),
    }));
  }
  if (!name) return null;
  return { kind, name, products: [product], pages: { [product]: pagePath(filePath) }, usage, description, params };
}

/**
 * Where a reference page is published, under its product's reference on
 * docs.inedo.com: the archive's folder and file name, as the site writes
 * them (`Operations/Configuration Files/deploy-configuration-file.html` is
 * `configuration-files/deploy-configuration-file`). The file name can't be
 * derived from the entry's name: DotNet's two `Build` operations are
 * `build` and `dotnet-build`.
 *
 * @param {string} filePath - The page's path in the archive
 * @returns {string}
 */
function pagePath(filePath) {
  const folder = path.posix.basename(path.posix.dirname(filePath)).toLowerCase().replace(/\s+/g, "-");
  return `${folder}/${path.posix.basename(filePath, ".html").toLowerCase()}`;
}

/**
 * Downloads the reference archives as a snapshot. Pages that are the same in
 * both products become one entry listing both.
 *
 * @returns {Promise<Snapshot>}
 */
async function fetchSnapshot() {
  const commit = await latestCommit(REFERENCE_REPO, REFERENCE_BRANCH, "Content");
  const referenceUrl = `https://raw.githubusercontent.com/${REFERENCE_REPO}/${commit}/Content`;

  /** @type {Map<string, RefEntry>} */
  const entries = new Map();
  for (const product of PRODUCTS) {
    for (const kind of /** @type {const} */ (["function", "operation"])) {
      const url = `${referenceUrl}/${product}/Reference/${kind}s.zip`;
      const response = await get(url);
      let pages = 0;
      for (const [filePath, data] of readZip(Buffer.from(await response.arrayBuffer()))) {
        if (!filePath.endsWith(".html") || /\/(functions|operations)\.html$/.test(filePath)) continue;
        const entry = parsePage(kind, product, filePath, data.toString("utf8"));
        if (!entry) continue;
        pages++;
        const key = JSON.stringify([entry.kind, entry.name, entry.usage, entry.description]);
        const existing = entries.get(key);
        if (existing) {
          existing.products.push(product);
          existing.pages[product] = entry.pages[product];
        } else {
          entries.set(key, entry);
        }
      }
      if (pages < MIN_PAGES_PER_ARCHIVE) {
        throw new Error(`${url}: only ${pages} pages could be read -- has the page format changed?`);
      }
      console.log(`Read ${pages} pages from ${url}`);
    }
  }
  const sorted = [...entries.values()].sort((a, b) =>
    compareNames(a.kind, b.kind) || compareNames(a.name, b.name) || compareNames(a.products[0], b.products[0]));
  return { source: `${referenceUrl}/{${PRODUCTS.join(",")}}/Reference/{functions,operations}.zip`, entries: sorted };
}

// -----------------------------------------------------------------------------
// GENERATE: snapshot -> src/inedo-reference-data.js
// -----------------------------------------------------------------------------

/**
 * @param {string} usage
 * @returns {string} The usage on one line, `Name(A, B)` style
 */
const oneLine = (usage) => usage.replace(/\s*\n\s*/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")");

/**
 * The namespace an operation is shown under (see NAMESPACE CORRECTIONS).
 *
 * @param {string} name
 * @param {string} usage
 * @param {ReadonlySet<string>} declared - NAMESPACES, lower-cased
 * @returns {string | null}
 */
function operationNamespace(name, usage, declared) {
  if (NAMESPACE_OVERRIDES[name]) return NAMESPACE_OVERRIDES[name];
  const printed = /^([A-Za-z]\w*)::/.exec(usage)?.[1];
  return printed && declared.has(printed.toLowerCase()) ? printed : null;
}

/**
 * An argument as the docs entries hold it: the description left out when it
 * only repeats the name.
 *
 * @param {RefParam} param
 * @returns {ReferenceParam}
 */
const cleanParam = ({ name, required, description, format }) => ({
  name,
  required,
  ...(format ? { format } : {}),
  ...(description && description !== name ? { description } : {}),
});

/**
 * An operation's arguments, for argument completion and hover: the first
 * product's, then any that another product adds. An argument is required
 * only when every product's page requires it (Otter's `ProGet::Promote`
 * doesn't need the `ToFeed` BuildMaster's does).
 *
 * @param {RefEntry[]} pages - The operation's pages in one namespace, one
 *   per product
 * @returns {ReferenceParam[]}
 */
function operationParams(pages) {
  /** @type {Map<string, ReferenceParam>} */
  const params = new Map();
  for (const param of pages.flatMap((v) => v.params)) {
    const key = param.name.toLowerCase();
    if (params.has(key)) continue;
    const required = pages.every((v) => v.params.some((p) => p.name.toLowerCase() === key && p.required));
    params.set(key, cleanParam({ ...param, required }));
  }
  return [...params.values()];
}

/**
 * An argument list in the compact form (see CompactEntry in
 * src/inedo-reference.js), or nothing when empty.
 *
 * @param {ReferenceParam[]} params
 * @returns {{ r?: (string | number)[][] }}
 */
function compactParams(params) {
  if (!params.length) return {};
  return {
    r: params.map((p) => {
      const tuple = [p.name, p.required ? 1 : 0, p.format ?? "", p.description ?? ""];
      while (tuple.length > 2 && tuple[tuple.length - 1] === "") tuple.pop();
      return tuple;
    }),
  };
}

/**
 * The pages of an entry, from its pages in the snapshot (one per product):
 * `docUrls` for the docs entry, and `u` for the compact one -- one path when
 * every product has the page at the same path (most do), else the path by
 * product letter.
 *
 * @param {RefEntry[]} pages
 * @param {string[]} products
 * @returns {{ docUrls: Record<string, string>, u: string | Record<string, string> }}
 */
function entryPages(pages, products) {
  const kind = pages[0].kind;
  /** @type {Record<string, string>} */
  const byProduct = Object.assign({}, ...pages.map((v) => v.pages));
  const letters = Object.entries(PRODUCT_LETTERS).filter(([, product]) => products.includes(product));
  const paths = new Set(letters.map(([, product]) => byProduct[product]));
  return {
    docUrls: Object.fromEntries(letters.map(([, product]) => [product, docsUrl(product, kind, byProduct[product])])),
    u: paths.size === 1 ? [...paths][0] : Object.fromEntries(letters.map(([letter, product]) => [letter, byProduct[product]])),
  };
}

/**
 * An entry's products, in PRODUCTS' order.
 *
 * @param {RefEntry[]} pages
 * @returns {string[]}
 */
const productsOf = (pages) => PRODUCTS.filter((product) => pages.some((page) => page.products.includes(product)));

/**
 * @param {string[]} products
 * @returns {string} Their letters, as a compact entry's `p`
 */
const productLetters = (products) =>
  Object.entries(PRODUCT_LETTERS).filter(([, product]) => products.includes(product)).map(([letter]) => letter).join("");

/**
 * The forms of an entry's other pages that differ from its own signature,
 * each with the products it's for.
 *
 * @param {RefEntry[]} pages - The entry's other pages
 * @param {(page: RefEntry) => string} form - The signature a page gives
 * @param {string} signature - The entry's own
 * @returns {[string, string][]}
 */
const differingForms = (pages, form, signature) => pages
  .map((page) => /** @type {[string, string]} */ ([page.products.join(" and "), form(page)]))
  .filter(([, other]) => other !== signature);

/**
 * @param {RefEntry} page
 * @returns {string} An operation's signature, without its namespace
 */
const operationForm = (page) => oneLine(page.usage.replace(/^\w+::/, ""));

/**
 * @param {RefEntry} page
 * @returns {string} A function's signature, without its sigil
 */
const functionForm = (page) => oneLine(page.usage).replace(/^[$@%]/, "");

/**
 * One operation of one namespace, as a docs entry and in compact form (whose
 * namespace {@link addOperation} adds).
 *
 * @param {string | null} namespace
 * @param {RefEntry[]} pages - Its pages, the main product's first
 * @returns {{ doc: ReferenceDoc, entry: CompactEntry }}
 */
function operationEntry(namespace, pages) {
  const [{ name, description }, ...rest] = pages;
  const products = productsOf(pages);
  const params = operationParams(pages);
  const { docUrls, u } = entryPages(pages, products);
  const signature = operationForm(pages[0]);
  const overloads = differingForms(rest, operationForm, signature);
  return {
    doc: {
      namespace,
      name,
      signature,
      ...(overloads.length ? { overloads: overloads.map(([product, s]) => ({ product, signature: s })) } : {}),
      snippet: operationSnippet(name, signature, params),
      description,
      documentation: referenceDocumentation(null, products),
      products,
      params: params.map(operationParam),
      docUrls,
    },
    entry: {
      p: productLetters(products),
      d: description,
      ...compactParams(params),
      ...(signature !== operationSignature(name, params) ? { s: signature } : {}),
      ...(overloads.length ? { o: overloads } : {}),
      u,
    },
  };
}

/**
 * Adds the operations of one name. Same-named operations in different
 * namespaces are different ones (`DevEnv::Build` / `DotNet::Build`): the
 * first namespace's is the entry, the others' are its variants, stored as
 * `Namespace::Name`.
 *
 * @param {Reference} reference - Added to
 * @param {RefEntry[]} pages - Every page of that name, the main product's first
 * @param {ReadonlySet<string>} declared - NAMESPACES, lower-cased
 * @returns {void}
 */
function addOperation({ tables, compact }, pages, declared) {
  const { name } = pages[0];
  /** @type {Map<string | null, RefEntry[]>} */
  const byNamespace = new Map();
  for (const page of pages) {
    const namespace = operationNamespace(name, page.usage, declared);
    byNamespace.set(namespace, [...(byNamespace.get(namespace) ?? []), page]);
  }
  [...byNamespace].forEach(([namespace, namespacePages], i) => {
    const { doc, entry } = operationEntry(namespace, namespacePages);
    if (i === 0) {
      tables.operationDocs[name] = doc;
      compact.operations[name] = { ...(namespace ? { n: namespace } : {}), ...entry };
    } else {
      (tables.operationVariants[name] ??= []).push(doc);
      compact.operations[`${namespace ?? "Core"}::${name}`] = entry;
    }
  });
}

/**
 * Adds a function: one entry for every product, other products' differing
 * forms as overloads. One without a sigil goes into all three tables.
 *
 * @param {Reference} reference - Added to
 * @param {RefEntry[]} pages - Its pages, the main product's first
 * @returns {void}
 */
function addFunction({ tables, compact }, pages) {
  const [primary, ...rest] = pages;
  const products = productsOf(pages);
  const sigil = /^[$@%]/.exec(primary.name)?.[0];
  const bare = primary.name.replace(/^[$@%]/, "");
  const params = primary.params.map(cleanParam);
  const { docUrls, u } = entryPages(pages, products);
  const base = functionForm(primary);
  const overloads = differingForms(rest, functionForm, base);
  for (const s of sigil ? [sigil] : ["$", "@", "%"]) {
    const signature = `${s}${base}`;
    tables[s === "$" ? "scalarFunctionDocs" : s === "@" ? "vectorFunctionDocs" : "mapFunctionDocs"][bare] = {
      namespace: null,
      name: `${s}${bare}`,
      signature,
      ...(overloads.length ? { overloads: overloads.map(([product, f]) => ({ product, signature: `${s}${f}` })) } : {}),
      ...(signature.includes("(") ? {} : { snippet: `\\${s}${bare}` }),
      description: primary.description,
      documentation: referenceDocumentation(params, products),
      products,
      ...(sigil ? {} : { anySigil: /** @type {const} */ (true) }),
      docUrls,
    };
  }
  compact.functions[primary.name] = {
    p: productLetters(products),
    d: primary.description,
    ...compactParams(params),
    ...(base !== functionSignature(bare, params) ? { s: base } : {}),
    ...(overloads.length ? { o: overloads } : {}),
    u,
  };
}

/**
 * The reference in both forms {@link buildReference} makes.
 *
 * @typedef {{
 *   tables: ReferenceTables,
 *   compact: { functions: Record<string, CompactEntry>, operations: Record<string, CompactEntry> }
 * }} Reference
 */

/**
 * Builds the reference from the snapshot, twice over: `tables`, the four
 * docs tables as language-data.js uses them (keyed like the hand-written
 * ones: functions by bare name, operations by name), and `compact`, what
 * src/inedo-reference-data.js stores -- which `expandReference` turns back
 * into exactly `tables` (a unit test checks it). A function the reference
 * lists without a sigil (`MapAdd`, `Eval`, `FromJson`) can be called with any
 * sigil -- the sigil picks the return type -- so it goes into all three
 * function tables, marked `anySigil`, and is stored once.
 *
 * @param {Snapshot} snapshot
 * @param {ReadonlySet<string>} declared - NAMESPACES, lower-cased
 * @returns {Reference}
 */
function buildReference(snapshot, declared) {
  /** @type {Map<string, RefEntry[]>} */
  const byName = new Map();
  for (const entry of snapshot.entries) {
    const key = `${entry.kind}:${entry.name}`;
    byName.set(key, [...(byName.get(key) ?? []), entry]);
  }

  /** @type {Reference} */
  const reference = {
    tables: { scalarFunctionDocs: {}, vectorFunctionDocs: {}, mapFunctionDocs: {}, operationDocs: {}, operationVariants: {} },
    compact: { functions: {}, operations: {} },
  };
  for (const [, pages] of [...byName].sort(([a], [b]) => compareNames(a, b))) {
    // Otter first (it has most of them); other products' differing forms become overloads.
    pages.sort((a, b) => PRODUCTS.indexOf(a.products[0]) - PRODUCTS.indexOf(b.products[0]));
    if (pages[0].kind === "operation") addOperation(reference, pages, declared);
    else addFunction(reference, pages);
  }
  return reference;
}

/**
 * Renders src/inedo-reference-data.js: the compact reference, one entry per
 * line.
 *
 * @param {Snapshot} snapshot
 * @returns {string}
 */
function render(snapshot) {
  const declared = new Set([...NAMESPACES].map((n) => n.toLowerCase()));
  const { compact } = buildReference(snapshot, declared);
  /**
   * @param {Record<string, CompactEntry>} table
   * @returns {string} The table as an object literal, one entry per line
   */
  const renderTable = (table) =>
    "{\n" + Object.entries(table).map(([key, entry]) => `  ${JSON.stringify(key)}: ${JSON.stringify(entry)},`).join("\n") + "\n}";

  return `// @ts-check
// GENERATED by scripts/update-inedo-reference.js -- do not edit by hand.
/**
 * @fileoverview Every function and operation in Inedo's generated Otter and
 * BuildMaster reference (${snapshot.source}),
 * in compact form: src/inedo-reference.js expands it into docs entries, which
 * language-data.js merges under its hand-written tables (whose entries win).
 *
 * To update: \`npm run update:reference\` (fetches the reference, then
 * regenerates this file and the grammar's name lists).
 */

/** @typedef {import("./inedo-reference").CompactEntry} CompactEntry */

/**
 * Functions, keyed with their sigil -- or without, when any sigil works.
 * @type {Record<string, CompactEntry>}
 */
const functions = ${renderTable(compact.functions)};

/**
 * Operations, keyed by name.
 * @type {Record<string, CompactEntry>}
 */
const operations = ${renderTable(compact.operations)};

module.exports = { functions, operations };
`;
}

/** How many docs pages --check-links requests at once. */
const LINK_CHECK_CONCURRENCY = 8;

/**
 * Requests every docs page hover links to (each entry's `docUrls`, from
 * src/language-data.js) and lists those that docs.inedo.com doesn't serve:
 * a missing page redirects rather than giving 404.
 *
 * @returns {Promise<number>} The process exit code
 */
async function checkLinks() {
  // Loaded here, not above: it loads the very file this script may have to repair.
  const data = require("../src/language-data");
  const docs = [
    ...[data.operationDocs, data.scalarFunctionDocs, data.vectorFunctionDocs, data.mapFunctionDocs, data.variableDocs]
      .flatMap((table) => Object.values(table)),
    ...Object.values(data.operationVariants).flat(),
  ];
  const urls = [...new Set(docs.flatMap((doc) => Object.values(doc.docUrls ?? {})))];
  /** @type {string[]} */
  const broken = [];
  let next = 0;
  const worker = async () => {
    while (next < urls.length) {
      const url = urls[next++];
      try {
        const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
        if (response.status !== 200) broken.push(`${response.status} ${url}`);
      } catch (err) {
        broken.push(`${err instanceof Error ? err.message : err} ${url}`);
      }
    }
  };
  await Promise.all(Array.from({ length: LINK_CHECK_CONCURRENCY }, worker));
  if (broken.length) {
    console.error(`${broken.length} of ${urls.length} docs pages aren't served:\n${broken.sort().join("\n")}`);
    return 1;
  }
  console.log(`All ${urls.length} docs pages are served.`);
  return 0;
}

/**
 * Runs the command-line options described at the top of this file.
 *
 * @returns {Promise<number>} The process exit code.
 */
async function main() {
  const { values } = parseArgs({
    options: { "check-links": { type: "boolean" }, fetch: { type: "boolean" }, check: { type: "boolean" } },
  });
  if (values["check-links"]) return checkLinks();

  const snapshot = values.fetch
    ? await fetchSnapshot()
    : /** @type {Snapshot} */ (JSON.parse(fs.readFileSync(SNAPSHOT_PATH, "utf8")));
  const output = render(snapshot);
  // Only now: a download the generator can't handle leaves the old snapshot.
  if (values.fetch) fs.writeFileSync(SNAPSHOT_PATH, JSON.stringify(snapshot, null, 1) + "\n");

  return updateGeneratedFile(OUTPUT_PATH, output, {
    check: values.check,
    sources: "scripts/inedo-reference.json or the\nnamespace corrections in scripts/update-inedo-reference.js",
    command: "node scripts/update-inedo-reference.js",
  });
}

if (require.main === module) runMain(main);

module.exports = { buildReference, fetchSnapshot, parsePage };
