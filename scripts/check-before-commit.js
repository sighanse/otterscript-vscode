#!/usr/bin/env node
/**
 * check-before-commit.js
 *
 * A Claude Code hook (.claude/settings.json): when Claude is about to run
 * `git commit`, runs `npm run check` first and blocks the command if it fails.
 * It checks the files as they are before the command: one that also edits
 * files, then commits them, is checked without those edits.
 *
 * Reads the hook's JSON input from stdin. Exit code 2 blocks the command and
 * shows stderr to Claude; 0 lets it run.
 */

"use strict";

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");

const ROOT = path.join(__dirname, "..");

/** Shorter than the hook's own timeout, after which the commit would go ahead. */
const TIMEOUT_MS = 240_000;

/** How much of the end of the output Claude gets: the failures are there. */
const MAX_OUTPUT = 8000;

/**
 * `git commit`, also with options before `commit` (`git -C path commit`), but
 * not `git commit-graph` or a quoted "git commit" in a search.
 *
 * Each option matches in one way only: with two, the time doubles with every
 * option of a command that isn't a commit.
 */
const GIT_COMMIT = /(?<![\w."'-])git(?:\.exe)?(?:\s+(?:-[cC]\s+(?:"[^"]*"|'[^']*'|[^\s"']+)|(?!-[cC]\s)-[\w-]+(?:=\S+)?))*\s+commit(?![\w-])/;

/**
 * @param {string} command - A shell command
 * @returns {boolean} Whether it makes a commit
 */
function makesCommit(command) {
  return GIT_COMMIT.test(command);
}

/**
 * Runs `npm run check` in the project.
 *
 * @returns {{ passed: boolean, output: string }}
 */
function runCheck() {
  // Through a shell: Windows can't start npm.cmd without one.
  const { status, stdout, stderr, error } = spawnSync("npm run check", {
    cwd: ROOT,
    encoding: "utf8",
    shell: true,
    timeout: TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { passed: status === 0, output: `${stdout ?? ""}${stderr ?? ""}${error ? `\n${error.message}` : ""}` };
}

/**
 * Decides about one command.
 *
 * @param {{ tool_input?: { command?: unknown } }} input - The hook's input
 * @param {() => { passed: boolean, output: string }} [check]
 * @returns {string | null} Why the command is blocked, or null if it may run
 */
function reasonToBlock(input, check = runCheck) {
  const command = input.tool_input?.command;
  if (typeof command !== "string" || !makesCommit(command)) return null;
  const { passed, output } = check();
  return passed ? null : `npm run check failed, so nothing was committed. Fix what it reports, then commit again.\n\n${output.trim().slice(-MAX_OUTPUT)}`;
}

if (require.main === module) {
  parseArgs({ options: {} }); // It takes none: fail on one instead of ignoring it.
  const reason = reasonToBlock(JSON.parse(fs.readFileSync(0, "utf8")));
  if (reason !== null) {
    console.error(reason);
    process.exitCode = 2;
  }
}

module.exports = { MAX_OUTPUT, makesCommit, reasonToBlock };
