// @ts-check
/**
 * @fileoverview The Claude Code hook that runs `npm run check` before a commit.
 */

const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const { assertLinearTime } = require("./timing");
const settings = require("../../.claude/settings.json");
const { MAX_OUTPUT, makesCommit, reasonToBlock } = require("../../scripts/check-before-commit.js");

const SCRIPT = path.join(__dirname, "..", "..", "scripts", "check-before-commit.js");

describe("makesCommit", () => {
  for (const command of [
    "git commit -m 'fix: x'",
    "git add -A && git commit -qam x",
    "cd /repo; GIT_AUTHOR_NAME=\"A B\" git commit",
    "npm test\ngit commit",
    "git -C \"/a b\" -c user.name=x --no-pager commit --amend",
    "/usr/bin/git commit",
    "(git commit)",
  ]) it(`finds one in ${JSON.stringify(command)}`, () => assert.equal(makesCommit(command), true));

  for (const command of [
    "git status",
    "git log --grep commit",
    "git show commit",
    "git commit-graph write",
    "grep -rn \"git commit\" .",
    "npm run check",
    "legit commit",
  ]) it(`finds none in ${JSON.stringify(command)}`, () => assert.equal(makesCommit(command), false));

  // Few enough that the exponential version ends too, after several seconds.
  for (const [option, count] of /** @type {[string, number][]} */ ([[" --x", 29], [" -c", 44], [" -C --", 24]])) {
    it(`takes linear time on many "${option}"`, () => {
      assertLinearTime(() => assert.equal(makesCommit(`git${option.repeat(count)} status`), false));
      assertLinearTime(() => makesCommit(`git${option.repeat(20000)} status`));
    });
  }
});

describe("reasonToBlock", () => {
  const commit = { tool_input: { command: "git commit -m x" } };

  it("runs no check for another command", () => {
    const check = () => assert.fail("the check ran");
    assert.equal(reasonToBlock({ tool_input: { command: "git status" } }, check), null);
    assert.equal(reasonToBlock({}, check), null);
  });

  it("lets a commit through when the check passes", () => {
    assert.equal(reasonToBlock(commit, () => ({ passed: true, output: "fine" })), null);
  });

  it("blocks it with the end of the output when the check fails", () => {
    const reason = reasonToBlock(commit, () => ({ passed: false, output: `START${"x".repeat(MAX_OUTPUT)}the failure\n` }));
    assert.match(reason ?? "", /npm run check failed[^]*the failure$/);
    assert.doesNotMatch(reason ?? "", /START/);
  });
});

describe("the hook", () => {
  it("is this script", () => {
    const [hook] = settings.hooks.PreToolUse[0].hooks;
    assert.deepEqual([hook.command, ...hook.args], ["node", "${CLAUDE_PROJECT_DIR}/scripts/check-before-commit.js"]);
  });

  it("reads its input from stdin", () => {
    const { status, stderr } = spawnSync(process.execPath, [SCRIPT], { input: JSON.stringify({ tool_input: { command: "ls" } }), encoding: "utf8" });
    assert.equal(stderr, "");
    assert.equal(status, 0);
  });
});
