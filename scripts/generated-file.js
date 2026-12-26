/**
 * generated-file.js
 *
 * What the update-* scripts, which each generate one file under src/, have in
 * common: comparing it with the file on disk or writing it, and running as a
 * command.
 */

"use strict";

const fs = require("node:fs");
const path = require("node:path");

/**
 * Writes a generated file, or with `check` only compares it with the one on
 * disk. Line endings don't count: git may have checked it out with CRLF.
 *
 * @param {string} file - The generated file's path
 * @param {string} output - What it should hold
 * @param {{ check?: boolean, sources: string, command: string }} options -
 *   `sources` says what it's generated from and `command` regenerates it,
 *   both for the message about a stale file
 * @returns {number} The process exit code: 1 for a stale file
 */
function updateGeneratedFile(file, output, { check, sources, command }) {
  const name = path.relative(process.cwd(), file);
  if (!check) {
    fs.writeFileSync(file, output);
    console.log(`Wrote ${name}`);
    return 0;
  }
  const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n") : "";
  if (current === output) {
    console.log(`${name} is up to date.`);
    return 0;
  }
  console.error(`${name} is out of date with ${sources}.\nRun: ${command}`);
  return 1;
}

/**
 * Runs a script's `main` and exits with its code, or with 1 and only the
 * message of an error.
 *
 * @param {() => Promise<number>} main
 * @returns {Promise<void>}
 */
async function runMain(main) {
  try {
    process.exitCode = await main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}

module.exports = { runMain, updateGeneratedFile };
