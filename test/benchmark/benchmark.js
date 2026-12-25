// @ts-check
/**
 * @fileoverview Compares the speed of `src/` with another commit's: the unit
 * tests' time limits (test/unit/timing.js) only catch a check that grows
 * with the square of its input, not one that became twice as slow.
 *
 * Both copies are timed on this machine, in turns, on the documents in
 * measure.js, so it doesn't matter how fast the machine is.
 *
 * Usage:
 *   npm run benchmark                   compare with origin/main
 *   npm run benchmark -- <commit>       compare with that commit, tag or branch
 *
 * Prints a Markdown table. Being slower isn't a failure: a new check costs
 * time. In GitHub Actions it is a warning on the run.
 */

const { execFileSync } = require("node:child_process");
const { mkdtempSync, rmSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");

/** How often each copy is timed; its fastest time counts, as the others were disturbed. */
const ROUNDS = 5;

/** How much slower a case must be to be reported: more than the noise between two runs of the same code. */
const SLOWER_RATIO = 1.3;

/** Differences below this many milliseconds are noise too, and nobody notices them. */
const SLOWER_MS = 1;

/**
 * @typedef {object} Comparison
 * @property {string} name
 * @property {number | undefined} before - Milliseconds; undefined for a feature the other commit doesn't have
 * @property {number} after
 * @property {boolean} slower
 */

/**
 * Compares the fastest times of each case.
 *
 * @param {Record<string, number>[]} before - The other commit's times, per round
 * @param {Record<string, number>[]} after - This copy's times, per round
 * @returns {Comparison[]}
 */
function compare(before, after) {
  /**
   * @param {Record<string, number>[]} rounds
   * @param {string} name
   * @returns {number | undefined}
   */
  const fastest = (rounds, name) => (name in rounds[0] ? Math.min(...rounds.map((times) => times[name])) : undefined);
  return Object.keys(after[0]).map((name) => {
    const old = fastest(before, name);
    const now = /** @type {number} */ (fastest(after, name));
    return { name, before: old, after: now, slower: old !== undefined && now >= old * SLOWER_RATIO && now - old >= SLOWER_MS };
  });
}

/**
 * The comparisons as a Markdown table.
 *
 * @param {Comparison[]} comparisons
 * @param {string} base - The other commit, as given
 * @returns {string}
 */
function formatTable(comparisons, base) {
  const rows = comparisons.map(({ name, before, after, slower }) => {
    const change = before === undefined ? "new" : `${(after / before).toFixed(2)}x${slower ? " ⚠️ slower" : ""}`;
    return `| ${name} | ${before === undefined ? "-" : before.toFixed(1)} | ${after.toFixed(1)} | ${change} |`;
  });
  return [`| Case | ${base} (ms) | This copy (ms) | Change |`, "|---|---:|---:|---|", ...rows].join("\n");
}

/**
 * Writes another commit's `src/` to `folder`.
 *
 * @param {string} commit
 * @param {string} folder
 * @returns {string} Its `src/`
 */
function extractSource(commit, folder) {
  const archive = path.join(folder, "src.tar");
  // Checked first, so a commit that starts with `-` is never read as an option.
  const sha = execFileSync("git", ["rev-parse", "--verify", "--quiet", "--end-of-options", `${commit}^{commit}`], { cwd: ROOT, encoding: "utf8" }).trim();
  execFileSync("git", ["archive", `--output=${archive}`, sha, "src"], { cwd: ROOT });
  // Relative names: GNU tar on Windows takes `C:` for a remote host.
  execFileSync("tar", ["-xf", "src.tar"], { cwd: folder });
  return path.join(folder, "src");
}

/**
 * Times a copy of `src/` in a new process (measure.js).
 *
 * @param {string} src
 * @returns {Record<string, number>}
 */
function measure(src) {
  return JSON.parse(execFileSync(process.execPath, [path.join(__dirname, "measure.js"), src], { encoding: "utf8" }));
}

/**
 * Times both copies in turns and prints the table.
 *
 * @param {string} base
 * @returns {void}
 */
function main(base) {
  const folder = mkdtempSync(path.join(os.tmpdir(), "otterscript-benchmark-"));
  try {
    const baseSource = extractSource(base, folder);
    /** @type {Record<string, number>[]} */
    const before = [];
    /** @type {Record<string, number>[]} */
    const after = [];
    for (let round = 1; round <= ROUNDS; round++) {
      console.error(`Round ${round} of ${ROUNDS}`);
      before.push(measure(baseSource));
      after.push(measure(path.join(ROOT, "src")));
    }
    const comparisons = compare(before, after);
    console.log(formatTable(comparisons, base));
    const slower = comparisons.filter((comparison) => comparison.slower);
    if (slower.length && process.env.GITHUB_ACTIONS) {
      // On stderr: stdout goes to the run's summary.
      console.error(`::warning title=Slower than ${base}::${slower.map(({ name }) => name).join(", ")} (see the run's summary)`);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try {
    main(process.argv[2] ?? "origin/main");
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}

module.exports = { compare, formatTable };
