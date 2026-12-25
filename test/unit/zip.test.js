// @ts-check
/**
 * @fileoverview Unit tests for scripts/zip.js: reading a zip archive.
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const { MAX_FILE_BYTES, readZip } = require("../../scripts/zip.js");
const { makeZip } = require("./make-zip");

/** Where the directory entry of a one-file archive starts. */
const DIRECTORY = Buffer.from([0x50, 0x4b, 0x01, 0x02]);

describe("readZip", () => {
  it("reads stored and deflated entries, and leaves out folders", () => {
    const files = readZip(makeZip({ "a.txt": "stored", "dir/": "", "dir/b.txt": "deflated ".repeat(100) }));
    assert.deepEqual([...files.keys()], ["a.txt", "dir/b.txt"]);
    assert.equal(files.get("a.txt")?.toString(), "stored");
    assert.equal(files.get("dir/b.txt")?.toString(), "deflated ".repeat(100));
  });

  it("rejects a file that isn't a zip", () => {
    assert.throws(() => readZip(Buffer.from("not a zip at all, just some text")), /not a zip archive/);
  });

  it("rejects an entry whose size, method or claimed size is wrong", () => {
    const zip = makeZip({ "a.txt": "stored" });
    const at = zip.indexOf(DIRECTORY);
    const size = Buffer.from(zip);
    size.writeUInt32LE(5, at + 24);
    assert.throws(() => readZip(size), /a\.txt: 6 bytes, but the archive says 5/);
    const method = Buffer.from(zip);
    method.writeUInt16LE(12, at + 10);
    assert.throws(() => readZip(method), /a\.txt: unsupported compression method 12/);
    const huge = Buffer.from(zip);
    huge.writeUInt32LE(MAX_FILE_BYTES + 1, at + 24);
    assert.throws(() => readZip(huge), /more than the \d+ allowed/);
  });

  it("stops unpacking at the limit, whatever size the archive claims", () => {
    const zip = makeZip({ "a.txt": "", "bomb.txt": Buffer.alloc(MAX_FILE_BYTES + 1) });
    zip.writeUInt32LE(10, zip.lastIndexOf(DIRECTORY) + 24);
    assert.throws(() => readZip(zip), { code: "ERR_BUFFER_TOO_LARGE" });
  });
});
