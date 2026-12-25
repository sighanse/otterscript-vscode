#!/usr/bin/env node
/**
 * check-all.js
 *
 * Runs what Sanity runs on Linux before a push, at the same time instead of
 * one after the other: `npm run check`, the integration tests on the oldest
 * supported VS Code and on current stable, and the web tests. Each one's
 * output is printed only if it fails. Packaging is left to Sanity: it writes
 * the bundles the tests are running from.
 *
 * The first run downloads both VS Code versions and VS Code for the Web. The
 * web tests need Playwright's Chromium (see CONTRIBUTING.md); on Linux
 * without a display, the integration tests need xvfb.
 *
 * Usage: npm run check:all
 */

"use strict";

const { spawn } = require("node:child_process");
const { cpSync, mkdtempSync, rmSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const WORKSPACE = path.join(ROOT, "test", "integration", "workspace");

/**
 * @typedef {object} Task
 * @property {string} name
 * @property {string[]} args - Arguments for `npm run`
 * @property {string} [workspace] - The integration tests' workspace folder
 */

/**
 * Runs one npm script and reports how it ended.
 *
 * @param {string} npm - npm's own script (`npm_execpath`), started with this
 *   Node: Windows can't start `npm.cmd` without a shell
 * @param {Task} task
 * @returns {Promise<boolean>} Whether it passed
 */
function run(npm, { name, args, workspace }) {
  const started = Date.now();
  let command = process.execPath;
  let commandArgs = [npm, "run", ...args];
  // VS Code needs a display.
  if (workspace && process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    commandArgs = ["-a", command, ...commandArgs];
    command = "xvfb-run";
  }
  return new Promise((resolve) => {
    /** @type {Buffer[]} */
    const output = [];
    let ended = false;
    /**
     * @param {boolean} passed
     * @param {string} [problem] - Why the command didn't start
     */
    const end = (passed, problem = "") => {
      if (ended) return; // A command that can't start reports both `error` and `close`.
      ended = true;
      const seconds = Math.round((Date.now() - started) / 1000);
      if (!passed) console.log(`\n${Buffer.concat(output).toString("utf8")}${problem}`);
      console.log(`${passed ? "✅" : "❌"} ${name} (${seconds} s)`);
      resolve(passed);
    };
    const child = spawn(command, commandArgs, {
      cwd: ROOT,
      env: { ...process.env, ...(workspace && { OTTERSCRIPT_TEST_WORKSPACE: workspace }) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk) => output.push(chunk));
    child.stderr.on("data", (chunk) => output.push(chunk));
    child.on("error", (err) => end(false, `Can't start ${command}: ${err.message}\n`));
    child.on("close", (code) => end(code === 0));
  });
}

/**
 * Runs the web tests, if their browser starts: without one, VS Code for the
 * Web's test runner waits forever instead of failing.
 *
 * @param {string} npm - See {@link run}
 * @returns {Promise<boolean>} Whether they passed
 */
async function runWebTests(npm) {
  const name = "Web tests";
  try {
    // The Playwright that @vscode/test-web uses, which isn't a dependency of ours.
    const { chromium } = require(require.resolve("playwright", { paths: [require.resolve("@vscode/test-web")] }));
    await (await chromium.launch()).close();
  } catch (err) {
    console.log(`\n${err instanceof Error ? err.message : err}\n❌ ${name}: the browser didn't start`);
    return false;
  }
  return run(npm, { name, args: ["--ignore-scripts", "test:web"] });
}

/**
 * Builds the bundles once, then runs every check at the same time.
 *
 * @returns {Promise<boolean>} Whether all passed
 */
async function main() {
  const npm = process.env.npm_execpath;
  if (!npm) {
    console.error("Run this with `npm run check:all`");
    return false;
  }
  // The desktop and web bundles with source maps, and the web tests': what
  // the pre-scripts of both kinds of tests build. They are skipped below
  // (--ignore-scripts), or one would rewrite a bundle another is loading.
  if (!await run(npm, { name: "Build", args: ["pretest:web"] })) return false;

  const temporary = mkdtempSync(path.join(os.tmpdir(), "otterscript-check-"));
  try {
    /**
     * @param {string} label - A configuration in .vscode-test.mjs
     * @returns {Task}
     */
    const integration = (label) => {
      const workspace = path.join(temporary, label);
      cpSync(WORKSPACE, workspace, { recursive: true });
      return { name: `Integration tests, ${label} VS Code`, args: ["--ignore-scripts", "test:integration", "--", "--label", label], workspace };
    };
    const results = await Promise.all([
      run(npm, { name: "npm run check", args: ["check"] }),
      run(npm, integration("minimum")),
      run(npm, integration("stable")),
      runWebTests(npm),
    ]);
    return results.every(Boolean);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

main().then((passed) => {
  if (!passed) process.exitCode = 1;
}, (err) => {
  console.error(err);
  process.exitCode = 1;
});
