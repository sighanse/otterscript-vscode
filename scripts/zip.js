/**
 * zip.js
 *
 * Reads a zip archive, for the scripts that need one: the packaged extension
 * (check-vsix.js) and Inedo's reference archives (update-inedo-reference.js).
 */

"use strict";

const zlib = require("node:zlib");

/**
 * The most one file in an archive may unpack to, far above any real one's
 * size: a small archive can claim to hold gigabytes.
 */
const MAX_FILE_BYTES = 50 * 1024 * 1024;

/**
 * The files of a zip archive, by name. Reads the central directory at the
 * end of the file, as unzip does, and inflates each entry; enough for the
 * archives vsce and Inedo write (no ZIP64, no encryption). Folders have no
 * entry of their own in the result.
 *
 * @param {Buffer} zip
 * @returns {Map<string, Buffer>}
 */
function readZip(zip) {
  // The end-of-central-directory record: 22 bytes plus a comment of at most 64 KB.
  let end = zip.length - 22;
  const lowest = Math.max(0, zip.length - 22 - 0xffff);
  while (end >= lowest && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < lowest) throw new Error("not a zip archive (no end of central directory)");

  const count = zip.readUInt16LE(end + 10);
  let entry = zip.readUInt32LE(end + 16);
  /** @type {Map<string, Buffer>} */
  const files = new Map();
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(entry) !== 0x02014b50) throw new Error(`broken central directory at entry ${i}`);
    const method = zip.readUInt16LE(entry + 10);
    const compressedSize = zip.readUInt32LE(entry + 20);
    const size = zip.readUInt32LE(entry + 24);
    const nameLength = zip.readUInt16LE(entry + 28);
    const extraLength = zip.readUInt16LE(entry + 30);
    const commentLength = zip.readUInt16LE(entry + 32);
    const local = zip.readUInt32LE(entry + 42);
    const name = zip.toString("utf8", entry + 46, entry + 46 + nameLength);
    entry += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith("/")) continue;

    if (method !== 0 && method !== 8) throw new Error(`${name}: unsupported compression method ${method}`);
    if (size > MAX_FILE_BYTES) throw new Error(`${name}: ${size} bytes, more than the ${MAX_FILE_BYTES} allowed`);
    // The data follows the entry's local header, whose name and extra field
    // lengths may differ from the central directory's.
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const stored = zip.subarray(start, start + compressedSize);
    // The limit holds for what is really unpacked, whatever size it claims.
    const data = method === 8 ? zlib.inflateRawSync(stored, { maxOutputLength: MAX_FILE_BYTES }) : stored;
    if (data.length !== size) throw new Error(`${name}: ${data.length} bytes, but the archive says ${size}`);
    files.set(name, data);
  }
  return files;
}

module.exports = { MAX_FILE_BYTES, readZip };
