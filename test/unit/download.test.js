// @ts-check
/**
 * @fileoverview Unit tests for scripts/download.js, with a stand-in for `fetch`.
 */

const { afterEach, describe, it, mock } = require("node:test");
const assert = require("node:assert/strict");

const { get, latestCommit } = require("../../scripts/download.js");

/**
 * Makes `fetch` answer every request the same way.
 *
 * @param {string} body
 * @param {number} [status]
 */
function answer(body, status = 200) {
  return mock.method(globalThis, "fetch", async () => new Response(body, { status }));
}

describe("download", () => {
  afterEach(() => mock.restoreAll());

  it("fails on an error status, naming the URL", async () => {
    answer("", 403);
    await assert.rejects(get("https://example.com/x"), /GET https:\/\/example\.com\/x: 403/);
  });

  it("asks for the last commit that changed the file", async () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const fetched = answer(JSON.stringify([{ sha }]));
    assert.equal(await latestCommit("owner/repo", "main", "a dir/file.json"), sha);
    assert.equal(String(fetched.mock.calls[0].arguments[0]),
      "https://api.github.com/repos/owner/repo/commits?sha=main&path=a+dir%2Ffile.json&per_page=1");
  });

  it("accepts nothing but a commit id, as it goes into generated code", async () => {
    for (const body of ["[]", "{}", "null", '[{"sha":"main"}]', '[{"sha":"*/ code() /*"}]', '[{"sha":7}]']) {
      mock.restoreAll();
      answer(body);
      await assert.rejects(latestCommit("owner/repo", "main", "f"), /gave no commit id/, body);
    }
  });
});
