/**
 * download.js
 *
 * Downloads from public GitHub repositories, for the update-* scripts.
 */

"use strict";

/** How long one download may take before it fails. */
const FETCH_TIMEOUT_MS = 60_000;

/**
 * A GET that fails on an error status or after {@link FETCH_TIMEOUT_MS}.
 *
 * @param {string} url
 * @returns {Promise<Response>}
 */
async function get(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`GET ${url}: ${response.status} ${response.statusText}`);
  return response;
}

/**
 * The last commit on a branch that changed a file or folder. Downloading
 * from it, and naming it in the snapshot, makes an update reproducible, and
 * the commit changes only when the content may have.
 *
 * @param {string} repository - Such as `Inedo/inedo-docs`
 * @param {string} branch
 * @param {string} file - The file or folder's path in the repository
 * @returns {Promise<string>} The full commit id
 */
async function latestCommit(repository, branch, file) {
  const query = new URLSearchParams({ sha: branch, path: file, per_page: "1" });
  /** @type {any} */
  const commits = await (await get(`https://api.github.com/repos/${repository}/commits?${query}`)).json();
  const sha = Array.isArray(commits) ? commits[0]?.sha : undefined;
  // It goes into download URLs and the comments of generated code, so
  // nothing but a commit id may get through.
  if (typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error(`${repository}: GitHub gave no commit id for ${file} on ${branch}`);
  }
  return sha;
}

module.exports = { FETCH_TIMEOUT_MS, get, latestCommit };
