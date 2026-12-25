/**
 * compare-names.js
 *
 * The order of the names in every generated file.
 */

"use strict";

/**
 * Sorts names the same way on every computer: without a fixed locale, a
 * generated file would depend on the language of whoever writes it, and
 * `npm run check` would call it stale on a computer with another one.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
const compareNames = (a, b) => a.localeCompare(b, "en");

module.exports = { compareNames };
