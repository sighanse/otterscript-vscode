const { defineConfig, globalIgnores } = require("eslint/config");
const js = require("@eslint/js");
const globals = require("globals");
const jsdoc = require("eslint-plugin-jsdoc");
const stylistic = require("@stylistic/eslint-plugin");
const nodePlugin = require("eslint-plugin-n");
// The Node.js of the oldest supported VS Code, shared with the desktop bundle.
const { EXTENSION_HOST_NODE } = require("./scripts/build.js");

/** Every file ESLint lints in this repo. */
const ALL_JS = ["**/*.{js,cjs,mjs}"];

module.exports = defineConfig([
  // -- Ignored everywhere (node_modules/ is ignored by default)
  globalIgnores([
    // VS Code builds downloaded by the integration tests
    ".vscode-test/**",
    ".vscode-test-web/**",
    // The bundle `npm run build` writes
    "dist/**"
  ]),

  // -- Applies to every linted file (no `files` filter)
  {
    linterOptions: {
      // Fail on `// eslint-disable*` comments that no longer suppress
      // anything, and on `/* eslint rule: ... */` ones that change nothing.
      reportUnusedDisableDirectives: "error",
      reportUnusedInlineConfigs: "error"
    }
  },

  // Base ESLint recommended rules (covers no-undef, no-redeclare,
  // no-unreachable, no-fallthrough, no-debugger, ... -- not repeated below)
  js.configs.recommended,

  // -- Module systems: CommonJS everywhere except .mjs (e.g. .vscode-test.mjs).
  //    ecmaVersion "latest" also provides the built-in ES globals.
  //    Tests and scripts run in Node and get its globals.
  {
    files: ["**/*.{js,cjs}"],
    ignores: ["src/**"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "commonjs",
      globals: globals.node
    }
  },
  {
    // The extension runs in VS Code's Node on the desktop and in a web worker
    // in VS Code for the Web: only the globals both have, so `process` or
    // `Buffer` fails here rather than in vscode.dev. (Globals of matching
    // blocks are merged, hence the `ignores` above instead of an override.)
    files: ["src/**/*.js"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "commonjs",
      globals: globals["shared-node-browser"]
    }
  },
  {
    files: ["**/*.mjs"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: globals.node
    }
  },

  {
    files: ALL_JS,
    plugins: { "@stylistic": stylistic, n: nodePlugin },

    rules: {
      "no-unused-vars": [
        "warn",
        {
          args: "all",
          argsIgnorePattern: "^_",   // Explicit opt-out for params
          varsIgnorePattern: "^_",   // Explicit opt-out for variables
          ignoreRestSiblings: true
        }
      ],
      "no-shadow": "warn",

      /*
       * Likely bugs (beyond recommended)
       */
      "array-callback-return": "error",        // e.g. a .map() callback that forgets to return
      "no-self-compare": "error",
      "no-unmodified-loop-condition": "error",
      "no-unreachable-loop": "error",
      // A `const`/`let` used above its declaration only works while the use
      // runs later (e.g. inside a callback); calling it earlier would throw.
      // Function declarations are hoisted, so they may appear in any order.
      "no-use-before-define": ["error", { functions: false, classes: false, variables: true }],

      /*
       * Low-risk readability
       */
      "eqeqeq": ["warn", "smart"],
      "no-empty": ["warn", { allowEmptyCatch: true }],
      "curly": ["warn", "multi-line"],
      "consistent-return": "warn",
      "object-shorthand": "warn",
      "prefer-const": "warn",
      "no-var": "error",
      "no-else-return": "warn",
      "no-lonely-if": "warn",
      "no-useless-return": "warn",
      "default-case": "warn",
      "default-case-last": "warn",
      // Line endings and final newline are enforced by .gitattributes plus the
      // mixed-line-ending / end-of-file-fixer pre-commit hooks; ESLint's own
      // formatting rules are deprecated, so the one style rule kept comes
      // from @stylistic: double quotes, unless that needs escaping.
      "@stylistic/quotes": ["warn", "double", { avoidEscape: true }],

      /*
       * Other
       */
      "no-process-exit": "error",
      "no-warning-comments": ["warn", {
        terms: ["TODO", "FIXME"],
        location: "start"
      }],
      "require-atomic-updates": "warn",
      "prefer-promise-reject-errors": "warn",
      "no-throw-literal": "error",
      "unicode-bom": "error",
      // A built-in required with the `node:` prefix (`require("node:fs")`)
      // is unmistakably the built-in, never an npm package of that name.
      "n/prefer-node-protocol": "error",

      "no-restricted-globals": ["error",
        { name: "window", message: "Use vscode.window instead." },
        { name: "document", message: "The extension host (Node.js, or a web worker in VS Code for the Web) has no DOM." },
        { name: "alert", message: "Use vscode.window.showInformationMessage()" },
        { name: "confirm", message: "Use vscode.window.showWarningMessage({ modal: true })" },
        { name: "prompt", message: "Use vscode.window.showInputBox()" },
        { name: "localStorage", message: "Use vscode.workspace.state or memento" },
        { name: "sessionStorage", message: "Use vscode.workspace.state or memento" }
      ],
    },
  },

  // -- JSDoc: every function declaration documented, with @param / @returns
  //    that match the code. Types are TypeScript-flavored and type-checked by
  //    `npm run check:js`, so this checks presence and shape, not types.
  {
    ...jsdoc.configs["flat/recommended-typescript-flavor-error"],
    files: ALL_JS,
  },
  {
    files: ALL_JS,
    settings: {
      jsdoc: {
        // This repo's file headers use @fileoverview (the plugin prefers @file).
        tagNamePreference: { file: "fileoverview" }
      }
    },
    rules: {
      // Style only -- not enforced:
      "jsdoc/require-param-description": "off",   // many params are self-explanatory
      "jsdoc/require-returns-description": "off",
      "jsdoc/require-property-description": "off",
      "jsdoc/tag-lines": "off",                   // blank-line layout inside a block
      "jsdoc/reject-any-type": "off",             // tests cast deliberately via {any}
      "jsdoc/no-defaults": "off"                  // `[name=default]` is understood by tsc
    }
  },
  {
    // Test helpers and callbacks: the doc they have must be correct, but a
    // block (or @returns) is not required on every small helper.
    files: ["test/**/*.js"],
    rules: {
      "jsdoc/require-jsdoc": "off",
      "jsdoc/require-returns": "off"
    }
  },

  {
    // Integration tests run under mocha inside VS Code (see .vscode-test.mjs),
    // the web tests under its browser build (see test/web/index.js).
    files: ["test/integration/**/*.js", "test/web/**/*.js"],
    languageOptions: {
      globals: globals.mocha
    }
  },
  {
    // The extension's own code runs in VS Code's Node, which is older than
    // the Node of the tests and scripts: no API or syntax newer than the
    // oldest supported VS Code's (the type check can't tell, as @types/node
    // doesn't record which version added what).
    files: ["src/**/*.js"],
    settings: { node: { version: EXTENSION_HOST_NODE } },
    rules: {
      "n/no-unsupported-features/node-builtins": "error",
      "n/no-unsupported-features/es-builtins": "error",
      "n/no-unsupported-features/es-syntax": "error",
      "n/no-deprecated-api": "error",
    }
  },
  {
    // Log through `log` (src/helpers.js), which writes to the OtterScript
    // output channel: users never see the console of the extension host.
    files: ["src/**/*.js"],
    rules: {
      "no-console": "error",
    }
  },
  {
    // scanner.js is the pure, dependency-free text layer, and json-check.js
    // and json-view.js are built on it -- keep them vscode-free (see their
    // @fileoverview). They may load only each other, as another module of
    // src/ (helpers.js, say) can load vscode itself. `\x2F` is a slash, which
    // would end the selector's regular expression.
    files: ["src/scanner.js", "src/json-check.js", "src/json-view.js"],
    rules: {
      "no-restricted-syntax": ["error", {
        selector: String.raw`CallExpression[callee.name='require'][arguments.0.value!=/^\.\x2F(scanner|json-check|json-view)(\.js)?$/]`,
        message: "This module must stay vscode-free and load only scanner.js, json-check.js or json-view.js; put vscode-dependent code in document-index.js, helpers.js or providers/.",
      }, {
        selector: "ImportExpression",
        message: "This module must stay vscode-free: load its few dependencies with require(), which lint checks.",
      }],
    }
  }
]);
