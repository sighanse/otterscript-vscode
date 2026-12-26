#!/usr/bin/env node
/**
 * prepare-release.js
 *
 * Sets the version of the next release in package.json and package-lock.json,
 * and turns CHANGELOG.md's `[Unreleased]` heading into the version and today's
 * date. Run again with the same version, it changes the date only. It commits
 * and publishes nothing (CONTRIBUTING.md, Releasing).
 *
 * Usage:
 *   npm run release:prepare 0.10.0
 */

"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { releaseNotes } = require("./release-notes.js");

/** @typedef {{ pkg: string, lock: string, changelog: string }} ReleaseFiles - The files' texts */

/**
 * Whether version `a` is higher than `b`.
 *
 * @param {string} a - Such as `0.10.0`
 * @param {string} b
 * @returns {boolean}
 */
function isHigher(a, b) {
  const [x, y] = [a, b].map((version) => version.split(".").map(Number));
  const i = x.findIndex((part, index) => part !== y[index]);
  return i !== -1 && x[i] > y[i];
}

/**
 * The files with `version` as the next release, dated `date`.
 *
 * @param {ReleaseFiles} files
 * @param {string} version - Such as `0.10.0`
 * @param {string} date - `YYYY-MM-DD`
 * @returns {ReleaseFiles}
 * @throws {Error} When the version isn't a higher one, or has no notes
 */
function prepareRelease(files, version, date) {
  // The Marketplace takes no suffix such as `-beta.1`.
  if (!/^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$/.test(version)) throw new Error(`Not a version: ${version}. Write it as 0.10.0`);
  const pkg = JSON.parse(files.pkg);
  const lock = JSON.parse(files.lock);
  const again = pkg.version === version;
  if (!again && !isHigher(version, pkg.version)) {
    throw new Error(`${version} isn't higher than the current version, ${pkg.version}`);
  }

  const heading = `## [${version}] - ${date}`;
  const old = again ? /^## \[(\d+\.\d+\.\d+)\] - .*$/m : /^## \[Unreleased\]\s*?$/m;
  const match = old.exec(files.changelog);
  if (!match || (again && match[1] !== version)) {
    throw new Error(`CHANGELOG.md has no '## [${again ? version : "Unreleased"}]' section to release`);
  }
  const changelog = files.changelog.replace(old, heading);
  releaseNotes(changelog, version); // Throws when the section is empty

  pkg.version = version;
  lock.version = version;
  lock.packages[""].version = version;
  return { pkg: `${JSON.stringify(pkg, null, 2)}\n`, lock: `${JSON.stringify(lock, null, 2)}\n`, changelog };
}

/**
 * Today's date here, not in UTC.
 *
 * @returns {string} `YYYY-MM-DD`
 */
function today() {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
}

if (require.main === module) {
  /**
   * @param {string} name
   * @returns {string}
   */
  const file = (name) => path.join(__dirname, "..", name);
  try {
    const { positionals } = parseArgs({ allowPositionals: true, options: {} });
    if (positionals.length !== 1) throw new Error("Give the version: npm run release:prepare 0.10.0");
    const [version] = positionals;
    const date = today();
    const files = prepareRelease({
      pkg: fs.readFileSync(file("package.json"), "utf8"),
      lock: fs.readFileSync(file("package-lock.json"), "utf8"),
      changelog: fs.readFileSync(file("CHANGELOG.md"), "utf8"),
    }, version, date);
    fs.writeFileSync(file("package.json"), files.pkg);
    fs.writeFileSync(file("package-lock.json"), files.lock);
    fs.writeFileSync(file("CHANGELOG.md"), files.changelog);
    console.log(`Prepared ${version}, dated ${date}. Merging it to main starts the release.`);
  } catch (err) {
    console.error(/** @type {Error} */ (err).message);
    process.exitCode = 1;
  }
}

module.exports = { prepareRelease };
