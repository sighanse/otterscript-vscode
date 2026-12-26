// @ts-check
/**
 * @fileoverview Unit tests for the generated Inedo reference
 * (src/inedo-reference-data.js, from scripts/update-inedo-reference.js,
 * expanded by src/inedo-reference.js): how
 * language-data.js merges it under the hand-written tables, and the grammar
 * lists generated from the result (scripts/check-language-sync.js --write).
 *
 * Requires the vscode stub before helpers.js (which pulls in vscode) loads.
 */

require("../vscode-stub");

const fs = require("node:fs");
const path = require("node:path");
const { afterEach, describe, it, mock } = require("node:test");
const assert = require("node:assert/strict");

const data = require("../../src/language-data.js");
const { expandReference } = require("../../src/inedo-reference.js");
const reference = expandReference(require("../../src/inedo-reference-data.js"));
const { buildReference, fetchSnapshot, parsePage } = require("../../scripts/update-inedo-reference.js");
const { isAvailableIn } = require("../../src/helpers.js");
const { makeZip } = require("./make-zip");
const { validateDocs } = require("./validate-docs");

describe("generated Inedo reference, merged into language-data", () => {
  it("expands the compact generated file into exactly the entries built from the snapshot", () => {
    const snapshot = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "scripts", "inedo-reference.json"), "utf8"));
    const declared = new Set([...data.NAMESPACES].map((n) => n.toLowerCase()));
    assert.deepStrictEqual(reference, buildReference(snapshot, declared).tables);
  });

  it("adds functions and operations the hand-written tables don't have", () => {
    assert.ok(data.operationDocs["Extract-ZipFile"], "Extract-ZipFile");
    assert.ok(data.operationDocs["Ensure-DscResource"], "Ensure-DscResource");
    assert.ok(data.scalarFunctionDocs["PythonPath"], "$PythonPath");
    assert.match(data.operationDocs["Extract-ZipFile"].documentation ?? "", /From Inedo's/);
  });

  it("keeps the hand-written entry where both exist", () => {
    assert.notEqual(data.scalarFunctionDocs["Substring"], reference.scalarFunctionDocs["Substring"]);
    assert.doesNotMatch(data.scalarFunctionDocs["Substring"].documentation ?? "", /From Inedo's/);
  });

  it("never shadows ProGet's hand-written variables with BuildMaster's", () => {
    // $PackageVersion is in variableDocs (ProGet) and in the BuildMaster reference.
    assert.ok(reference.scalarFunctionDocs["PackageVersion"]);
    assert.equal(data.scalarFunctionDocs["PackageVersion"], undefined);
    assert.ok(data.variableDocs["PackageVersion"]);
  });

  it("puts a function Inedo lists without a sigil into all three tables", () => {
    assert.equal(data.scalarFunctionDocs["MapAdd"]?.name, "$MapAdd");
    assert.equal(data.vectorFunctionDocs["MapAdd"]?.name, "@MapAdd");
    assert.equal(data.mapFunctionDocs["MapAdd"]?.name, "%MapAdd");
  });

  it("marks the functions Inedo lists without a sigil as anySigil", () => {
    for (const table of /** @type {const} */ (["scalarFunctionDocs", "vectorFunctionDocs", "mapFunctionDocs"])) {
      assert.equal(reference[table]["MapAdd"]?.anySigil, true, table);
    }
    assert.equal(reference.scalarFunctionDocs["ToJson"]?.anySigil, undefined);
  });

  it("derives the @ and % forms of a hand-written anySigil function from its $ entry", () => {
    for (const key of ["FromJson", "ListItem", "Eval", "GetVariableValue"]) {
      const scalar = data.scalarFunctionDocs[key];
      assert.equal(scalar.anySigil, true, `$${key} takes the mark`);
      for (const [sigil, table] of /** @type {const} */ ([["@", "vectorFunctionDocs"], ["%", "mapFunctionDocs"]])) {
        const form = data[table][key];
        assert.equal(form.name, `${sigil}${key}`);
        assert.equal(form.signature, scalar.signature?.replace(/^\$/, sigil));
        assert.equal(form.documentation, scalar.documentation, `${sigil}${key} shares the $ entry's docs`);
        assert.ok(form.snippet?.startsWith(`${sigil}${key}(`), form.snippet);
      }
    }
  });

  it("gives operations their arguments, in params rather than in the documentation", () => {
    const copy = reference.operationDocs["Copy-Files"];
    assert.deepEqual(copy.params?.find((p) => p.name === "To"), { name: "To", required: true, description: "Target directory", format: "text" });
    assert.ok(copy.params?.every((p) => p.description !== p.name), "no description that only repeats the name");
    assert.doesNotMatch(copy.documentation, /\*\*Arguments:\*\*/);
    // A hand-written operation takes the reference's list.
    assert.ok(data.operationDocs["Execute-PowerShell"].params?.some((p) => p.name === "Text"));
  });

  it("uses only declared namespaces (none for InedoCore; BuildMaster's own DB, Packages and System kept)", () => {
    for (const doc of Object.values(reference.operationDocs)) {
      assert.ok(doc.namespace === null || data.NAMESPACES.has(doc.namespace), `${doc.name}: ${doc.namespace}`);
    }
    assert.equal(reference.operationDocs["Sleep"].namespace, null, "InedoCore::Sleep");
    assert.equal(reference.operationDocs["Backup-Database"].namespace, "DB", "DB::Backup-Database");
    assert.equal(reference.operationDocs["Attach-Package"].namespace, "Packages");
    assert.equal(reference.operationDocs["Backup-Application"].namespace, "System");
    assert.equal(reference.operationDocs["SHExec"].namespace, "Linux", "corrected from source");
    assert.equal(reference.operationDocs["Ensure-Release"].namespace, null, "BuildMaster's own; GitHub's is a variant");
  });

  it("keeps same-named operations of different namespaces apart, looked up by namespace", () => {
    assert.deepEqual(Object.keys(data.operationVariants).sort(), ["Build", "Create-Issue", "Create-Package", "Ensure-Release"]);
    assert.equal(data.lookupOperation("Build")?.namespace, "DevEnv");
    assert.equal(data.lookupOperation("Build", "dotnet")?.namespace, "DotNet", "namespaces ignore case");
    assert.equal(data.lookupOperation("Ensure-Release", "Core")?.namespace, null, "Core:: names the built-in");
    assert.equal(data.lookupOperation("Copy-Files", "Files"), data.operationDocs["Copy-Files"]);
    assert.equal(data.lookupOperation("Exec", "InedoCore"), data.operationDocs["Exec"], "the extension's name, too");
    assert.equal(data.lookupOperation("Copy-Files", "InedoCore"), undefined, "it is in Files");
    assert.equal(data.lookupOperation("log-information"), data.operationDocs["Log-Information"], "names ignore case");
    assert.equal(data.lookupOperation("Frobnicate"), undefined);
    assert.equal(data.lookupOperation("constructor"), undefined);
    // A namespace none of its forms has: some other extension's operation.
    assert.equal(data.lookupOperation("Copy-Files", "Kubernetes"), undefined);
    assert.equal(data.operationArguments("Copy-Files", "Kubernetes"), undefined);
    // Each its own arguments and overloads: NuGet's isn't an overload of ProGet's.
    assert.ok(data.operationDocs["Create-Package"].overloads?.every((o) => o.signature.startsWith("Create-Package(Name:")));
    /** @param {import("../../src/language-data.js").DocParam[] | undefined} params */
    const required = (params) => params?.filter((p) => p.required).map((p) => p.name);
    assert.deepEqual(required(data.operationArguments("Create-Issue", "Jira")), ["Title", "Type"]);
    // Unqualified: every form's arguments, required only where all require it.
    assert.deepEqual(required(data.operationArguments("Create-Issue")), ["Title"]);
    assert.ok(data.operationArguments("Create-Issue")?.some((p) => p.name === "Type"));
  });

  it("marks output arguments (the reference's ⇒), without the marker in their description", () => {
    const body = data.operationDocs["Get-Http"].params?.find((p) => p.name === "ResponseBody");
    assert.deepEqual(body, { name: "ResponseBody", required: false, format: "text", description: "Store response as", output: true });
    assert.equal(data.operationDocs["Get-Http"].params?.find((p) => p.name === "Url")?.output, undefined);
  });

  it("writes output arguments with => in signatures, as they are called", () => {
    assert.match(data.operationDocs["Get-Http"].signature ?? "", /\[ResponseBody => <text>\]/);
    assert.match(data.operationDocs["Get-Http"].signature ?? "", /Url: <text>/, "inputs keep ':'");
    for (const doc of [...Object.values(data.operationDocs), ...Object.values(data.operationVariants).flat()]) {
      for (const p of doc.params ?? []) {
        if (p.output) assert.ok(!new RegExp(`[(,[]\\s*${p.name}\\s*:`).test(doc.signature ?? ""), `${doc.name}: ${p.name}`);
      }
    }
  });

  it("marks the PowerShell names Inedo recommends against, pointing at the alias to write", () => {
    assert.equal(data.operationDocs["PSCall1"].superseded?.by, "PSCall", "the older operation");
    assert.equal(data.operationDocs["PSEnsure2"].superseded?.by, "PSEnsure", "the alias's own name");
    assert.match(data.operationDocs["PSVerify2"].signature ?? "", /^PSVerify2\(/);
    assert.equal(data.operationDocs["PSVerify2"].namespace, data.operationDocs["PSVerify"].namespace);
    assert.equal(data.operationDocs["PSCall"].superseded, undefined);
  });

  it("hand-written entries use the parameter names of Inedo's reference", () => {
    // Deliberate differences: ProGet's forms of $PackageHash/$PackageProperty
    // (BuildMaster's are their overloads), and the vararg functions the
    // reference prints without any parameter list.
    const exceptions = new Set(["PackageHash", "PackageProperty", "Coalesce", "ListConcat"]);
    /** @param {string | undefined} signature */
    const params = (signature) =>
      (/\(([\s\S]*)\)/.exec(signature ?? "")?.[1] ?? "").split(",")
        .map((p) => p.replace(/[[\]\s]/g, "").replace(/(:|=>)[\s\S]*$/, ""))
        .filter(Boolean)
        .sort();
    for (const table of /** @type {const} */ (["scalarFunctionDocs", "vectorFunctionDocs", "mapFunctionDocs", "operationDocs"])) {
      for (const [key, doc] of Object.entries(data[table])) {
        const generated = reference[table][key];
        if (!generated || generated === doc || exceptions.has(key)) continue;
        assert.deepEqual(params(doc.signature), params(generated.signature), `${doc.name}: ${doc.signature} vs ${generated.signature}`);
      }
    }
  });

  it("knows which products have each entry", () => {
    assert.deepEqual(data.operationDocs["Ensure-Server"].products, ["Otter"]);
    assert.deepEqual(data.scalarFunctionDocs["ReleaseName"].products, ["BuildMaster"]);
    // Hand-written: inherits the reference's list, or sets its own.
    assert.deepEqual(data.scalarFunctionDocs["Substring"].products, ["Otter", "BuildMaster"]);
    assert.deepEqual(data.scalarFunctionDocs["PackageHash"].products, ["ProGet", "BuildMaster"]);
    assert.deepEqual(data.variableDocs["FeedName"].products, ["ProGet"]);
    assert.equal(data.operationDocs["Log-Information"].products, undefined, "every product");
  });

  it("links each entry to its page for every product that has it", () => {
    const generated = [
      ...["scalarFunctionDocs", "vectorFunctionDocs", "mapFunctionDocs", "operationDocs"]
        .flatMap((table) => Object.values(/** @type {any} */ (reference)[table])),
      ...Object.values(reference.operationVariants).flat(),
    ];
    const missing = generated.filter((doc) => doc.products.some((/** @type {string} */ p) => !doc.docUrls[p])).map((doc) => doc.name);
    assert.deepEqual(missing, []);
    // The page is the reference's file, not the name: DotNet's two `Build`s.
    assert.equal(data.operationDocs.Build.docUrls?.BuildMaster, "https://docs.inedo.com/docs/buildmaster/reference/operations/dotnet/build");
    assert.equal(data.operationVariants.Build[0].docUrls?.BuildMaster, "https://docs.inedo.com/docs/buildmaster/reference/operations/dotnet/dotnet-build");
    // A page each product files elsewhere.
    assert.deepEqual(data.operationDocs.PYExec.docUrls, {
      Otter: "https://docs.inedo.com/docs/otter/reference/operations/general/execute-python-script",
      BuildMaster: "https://docs.inedo.com/docs/buildmaster/reference/operations/scripting/execute-python-script",
    });
    // Hand-written: the reference's pages, and ProGet's webhook page when ProGet has it.
    assert.match(data.scalarFunctionDocs.Substring.docUrls?.Otter ?? "", /\/otter\/reference\/functions\/strings\/substring$/);
    assert.match(data.variableDocs.FeedName.docUrls?.ProGet ?? "", /proget-notifications-custom-webhook$/);
    assert.deepEqual(Object.keys(data.scalarFunctionDocs.PackageHash.docUrls ?? {}), ["BuildMaster", "ProGet"]);
    assert.equal(data.keywordDocs.if.docUrls, undefined);
  });

  it("isAvailableIn: a product's own entries, core-engine ones for ProGet, everything for 'any'", () => {
    const otterOnly = { products: ["Otter"] };
    const both = { products: ["Otter", "BuildMaster"] };
    const progetOnly = { products: ["ProGet"] };
    assert.equal(isAvailableIn(otterOnly, "Otter"), true);
    assert.equal(isAvailableIn(otterOnly, "BuildMaster"), false);
    assert.equal(isAvailableIn(otterOnly, "ProGet"), false);
    assert.equal(isAvailableIn(both, "ProGet"), true, "core engine");
    assert.equal(isAvailableIn(progetOnly, "Otter"), false);
    assert.equal(isAvailableIn(progetOnly, "any"), true);
    assert.equal(isAvailableIn({}, "BuildMaster"), true, "no list = every product");
  });

  describe("every merged table passes validateDocs", () => {

    for (const table of ["scalarFunctionDocs", "vectorFunctionDocs", "mapFunctionDocs", "operationDocs", "variableDocs", "syntaxDocs", "keywordDocs", "executionDirectiveDocs"]) {
      it(table, () => {
        const { errors, warnings } = validateDocs(table, /** @type {any} */ (data)[table]);
        assert.deepEqual([...errors, ...warnings], []);
      });
    }
  });
});

describe("generated grammar lists", () => {
  const grammar = fs.readFileSync(path.join(__dirname, "..", "..", "syntaxes", "otterscript.tmLanguage.json"), "utf8");
  const operations = /"name": "keyword\.other\.operation\.otterscript",\s*"match": "\\\\b\(([^)]*)\)/.exec(grammar)?.[1].split("|") ?? [];

  it("lists the reference's operations, longest name first", () => {
    assert.ok(operations.includes("Extract-ZipFile"));
    assert.ok(operations.includes("PSCall"), "a namespace-less operation without a dash");
    const lengths = operations.map((n) => n.length);
    assert.deepEqual(lengths, [...lengths].sort((a, b) => b - a));
  });

  it("leaves out namespaced operations without a dash, which would color plain words", () => {
    assert.ok(!operations.includes("Build"), "DotNet::Build / DevEnv::Build");
    assert.ok(!operations.includes("Test"), "DotNet::Test");
  });
});

describe("exported docs tables", () => {
  it("are frozen, so no consumer can add, remove or replace an entry", () => {
    for (const name of ["operationDocs", "syntaxDocs", "keywordDocs", "executionDirectiveDocs", "variableDocs", "scalarFunctionDocs", "vectorFunctionDocs", "mapFunctionDocs", "operationVariants", "FUNCTION_TABLES"]) {
      assert.ok(Object.isFrozen(/** @type {Record<string, unknown>} */ (/** @type {unknown} */ (data))[name]), name);
    }
  });

  it("FUNCTION_TABLES maps each sigil to its function table", () => {
    assert.equal(data.FUNCTION_TABLES["$"], data.scalarFunctionDocs);
    assert.equal(data.FUNCTION_TABLES["@"], data.vectorFunctionDocs);
    assert.equal(data.FUNCTION_TABLES["%"], data.mapFunctionDocs);
  });
});

describe("reading Inedo's reference pages", () => {
  afterEach(() => mock.restoreAll());

  const OPERATION = `<section>notice</section><p>Copies &lt;files&gt;.</p>
<table><tr><th>Name</th></tr>
<tr><td>☆ Source folder (default)</td><td>Text</td><td>From</td><td>Required</td></tr>
<tr><td>Overwrite</td><td>True/False</td><td>Overwrite</td><td></td></tr></table>
<h4>Script usage:</h4><pre><code>Files::Copy-Files(\r\n  From: text\r\n);</code></pre>`;

  it("reads an operation's name, usage, arguments and page", () => {
    assert.deepEqual(parsePage("operation", "Otter", "Operations/Some Files/copy-files.html", OPERATION), {
      kind: "operation",
      name: "Copy-Files",
      products: ["Otter"],
      pages: { Otter: "some-files/copy-files" },
      usage: "Files::Copy-Files(\n  From: text\n);",
      description: "Copies <files>.",
      params: [
        { name: "From", required: true, description: "Source folder", format: "Text" },
        { name: "Overwrite", required: false, description: "Overwrite", format: "True/False" },
      ],
    });
  });

  it("reads a function's name from the page's title", () => {
    const html = "title: \"$Trim\"\n<p>Trims.</p><tr><td>☆ text</td><td>The text</td></tr><h4>Script usage:</h4><pre><code>$Trim(text)</code></pre>";
    const entry = parsePage("function", "BuildMaster", "Functions/Strings/trim.html", html);
    assert.equal(entry?.name, "$Trim");
    assert.deepEqual(entry?.params, [{ name: "text", required: true, description: "The text" }]);
  });

  it("skips a page without a script usage", () => {
    assert.equal(parsePage("operation", "Otter", "Operations/x.html", "<p>Overview</p>"), null);
  });

  it("refuses archives with too few pages it can read", async () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    mock.method(globalThis, "fetch", async (/** @type {string} */ url) => (url.startsWith("https://api.github.com/")
      ? new Response(JSON.stringify([{ sha }]))
      : new Response(new Uint8Array(makeZip({ "Functions/Strings/trim.html": "<p>Another layout</p>" })))));
    await assert.rejects(fetchSnapshot(), new RegExp(`${sha}/Content/Otter/Reference/functions\\.zip: only 0 pages could be read`));
  });
});
