// @ts-check
/**
 * @fileoverview Unit tests for scripts/update-adaptivecard-data.js: what it
 * reads from Microsoft's schema, and that it refuses one it can't read.
 */

const { afterEach, describe, it, mock } = require("node:test");
const assert = require("node:assert/strict");

const { buildData, fetchSchema, render } = require("../../scripts/update-adaptivecard-data.js");
const snapshot = require("../../scripts/adaptive-card-schema.json");

const SCHEMA = {
  definitions: {
    Size: { enum: ["small", "large"] },
    "Extendable.Item": { properties: { size: { $ref: "#/definitions/Size", version: "1.2" } } },
    Thing: {
      version: "1.1",
      allOf: [{ $ref: "#/definitions/Extendable.Item" }],
      properties: {
        type: { enum: ["Thing"] },
        size: {},
        "rtl?": { version: "1.5" },
        "choices.data": { version: "1.6" },
        height: { anyOf: [{ type: "string" }, { $ref: "#/definitions/Size" }] },
        plain: { version: "1.0" },
      },
    },
  },
};

describe("update-adaptivecard-data", () => {
  afterEach(() => mock.restoreAll());

  it("reads types, inherited properties and value lists", () => {
    const { types, properties, valueLists } = buildData(SCHEMA);
    assert.deepEqual(types.find(([name]) => name === "Thing"), ["Thing", "1.1"]);
    assert.ok(!types.some(([name]) => name === "Size" || name.startsWith("Extendable")));
    assert.deepEqual(properties, [["Thing", new Map([["rtl", { version: "1.5" }], ["size", { version: "1.2", values: "Size" }]])]]);
    assert.deepEqual(valueLists, [["Size", ["small", "large"]]]);
  });

  it("refuses a schema with too few types instead of writing nearly empty data", () => {
    assert.throws(() => render({ definitions: {} }), /only 0 card types/);
    assert.throws(() => render(/** @type {any} */ ({})), /only 0 card types/);
    assert.throws(() => render(SCHEMA), /only 1 card types/);
  });

  it("downloads the schema from a commit, and notes which", async () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const url = `https://raw.githubusercontent.com/microsoft/AdaptiveCards/${sha}/schemas/1.6.0/adaptive-card.json`;
    mock.method(console, "log", () => {});
    mock.method(globalThis, "fetch", async (/** @type {string} */ from) =>
      new Response(JSON.stringify(from === url ? { ...snapshot, $comment: "old" } : [{ sha }])));
    const schema = await fetchSchema();
    assert.deepEqual(schema, { ...snapshot, $comment: url });
    assert.equal(Object.keys(schema)[0], "$comment");
    assert.ok(render(schema).includes(`(${url})`));
  });
});
