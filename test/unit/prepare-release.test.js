// @ts-check
/**
 * @fileoverview Unit tests for scripts/prepare-release.js: the version and
 * the changelog's date, set for the next release.
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { prepareRelease } = require("../../scripts/prepare-release.js");

/**
 * The files of a project at 0.9.0, with `changelog` under the title.
 *
 * @param {string} changelog
 * @returns {{ pkg: string, lock: string, changelog: string }}
 */
const project = (changelog) => ({
  pkg: '{\n  "name": "x",\n  "version": "0.9.0"\n}\n',
  lock: '{\n  "version": "0.9.0",\n  "packages": {\n    "": {\n      "version": "0.9.0"\n    },\n    "node_modules/y": {\n      "version": "0.9.0"\n    }\n  }\n}\n',
  changelog: `# Changelog\n\n${changelog}`,
});
const RELEASED = "## [0.9.0] - 2026-12-26\n\n- Old\n";

describe("prepareRelease", () => {
  it("sets the version and dates the unreleased section", () => {
    const files = prepareRelease(project(`## [Unreleased]\n\n- New\n\n${RELEASED}`), "0.10.0", "2027-01-05");
    assert.equal(JSON.parse(files.pkg).version, "0.10.0");
    assert.equal(files.changelog, `# Changelog\n\n## [0.10.0] - 2027-01-05\n\n- New\n\n${RELEASED}`);
    const lock = JSON.parse(files.lock);
    assert.deepEqual([lock.version, lock.packages[""].version, lock.packages["node_modules/y"].version], ["0.10.0", "0.10.0", "0.9.0"]);
  });

  it("changes only the date when run again", () => {
    const files = project(`${RELEASED}\n## [0.8.0] - 2026-12-23\n\n- Older\n`);
    assert.deepEqual(prepareRelease(files, "0.9.0", "2026-12-28"),
      { ...files, changelog: files.changelog.replace("2026-12-26", "2026-12-28") });
  });

  it("leaves newer unreleased notes alone when run again", () => {
    const files = prepareRelease(project(`## [Unreleased]\n\n- New\n\n${RELEASED}`), "0.9.0", "2026-12-28");
    assert.equal(files.changelog, `# Changelog\n\n## [Unreleased]\n\n- New\n\n${RELEASED.replace("26\n", "28\n")}`);
  });

  it("refuses a version that isn't higher, or isn't one", () => {
    const files = project(`## [Unreleased]\n\n- New\n\n${RELEASED}`);
    for (const version of ["0.8.9", "0.10", "v0.10.0", "0.10.0-beta.1", "0.010.0"]) {
      assert.throws(() => prepareRelease(files, version, "2027-01-05"), /isn't higher|Not a version/, version);
    }
  });

  it("refuses a release without notes", () => {
    assert.throws(() => prepareRelease(project(RELEASED), "0.10.0", "2027-01-05"), /no '## \[Unreleased\]' section/);
    assert.throws(() => prepareRelease(project(`## [Unreleased]\n\n${RELEASED}`), "0.10.0", "2027-01-05"), /is empty/);
  });

  it("keeps the formatting of this project's files", () => {
    /**
     * @param {string} name
     * @returns {string}
     */
    const read = (name) => fs.readFileSync(path.join(__dirname, "../..", name), "utf8").replace(/\r\n/g, "\n");
    const files = { pkg: read("package.json"), lock: read("package-lock.json"), changelog: "## [Unreleased]\n\n- New\n" };
    const { version } = JSON.parse(files.pkg);
    const next = prepareRelease(files, "999.0.0", "2027-01-05");
    assert.equal(next.pkg, files.pkg.replace(`"version": "${version}"`, '"version": "999.0.0"'));
    assert.equal(next.lock.replaceAll("999.0.0", version), files.lock);
  });
});
