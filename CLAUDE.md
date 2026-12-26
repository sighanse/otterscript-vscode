# CLAUDE.md

Instructions for Claude Code in this repository, both locally and in the
`@claude` GitHub workflow (`.github/workflows/claude.yml`). Setup, commands
and the generated files are described in [CONTRIBUTING.md](CONTRIBUTING.md);
read it before changing code.

## The project

A VS Code extension for Inedo's OtterScript (ProGet, Otter, BuildMaster):
syntax highlighting, completion, hover, signature help, inlay hints,
diagnostics with quick fixes, formatting, and navigation. Plain JavaScript
(CommonJS) type-checked from JSDoc, bundled by esbuild (`scripts/build.js`) twice:
`dist/extension.js` for the desktop and `dist/web/extension.js` for VS Code
for the Web (vscode.dev, github.dev).

- `src/` uses only the `vscode` API: no Node built-ins (`fs`, `path`,
  `process`, `Buffer`) and no npm packages, as the web bundle runs in a
  browser. `npm run check` (`check:bundle`) fails otherwise, and its lint and
  type check only know the globals Node and browsers share
- The oldest supported VS Code is `engines.vscode` (1.85, Node 18.15):
  raising it means `@types/vscode`, the `@types/node` major and
  `EXTENSION_HOST_NODE` in `scripts/build.js`; `build.test.js` checks they
  agree
- `src/extension.js`: activation, settings, when diagnostics run
- `src/providers/`: one module per group of language features
- `src/diagnostics.js`, `src/adaptivecard.js`, `src/json-check.js`: the checks
- `src/scanner.js`: text scanning (strings, comments, template tags). It,
  `src/json-check.js` and `src/json-view.js` must stay free of `vscode`
  imports (lint enforces it)
- `src/document-index.js`: per-document caches built on the scanner
- `src/language-data.js`: hand-written docs tables, merged with Inedo's
  generated reference (`src/inedo-reference*.js`)

## Rules

- **Preferably no AI attribution.** Leave out a `Co-authored-by:` trailer
  naming Claude or Anthropic and a "Generated with" line in commit messages,
  PR descriptions and comments where you can. One that a tool adds by itself
  is no problem in a description or comment, and nothing to rewrite history
  for. Sanity warns about one in a pull request's commits. Locally, commit as
  the person whose git it is; on GitHub, your bot account is the author.
- **Run `npm run check` before every commit**, and fix what it reports. It runs
  ESLint, the type check, the generated-data checks and the unit tests. The
  pre-commit hooks don't run in the `@claude` workflow. A Claude Code hook
  (`.claude/settings.json`) runs it before a `git commit` and blocks the commit
  if it fails. It sees the files as they are before the command, so edit and
  commit in separate commands.
  Locally, `npm run check:all` also runs the integration and web tests: use it
  before pushing a change to what the extension does.
- **Never edit generated files by hand**: `src/inedo-reference-data.js`,
  `src/adaptivecard-data.js` and the name lists in
  `syntaxes/otterscript.tmLanguage.json`. Change their source and regenerate
  (see CONTRIBUTING.md).
- **Don't bump the version, tag or publish** unless asked. Merging a version
  bump to `main` starts a release (`publish.yml`).
- **zizmor's version is pinned twice**: `.github/workflows/actionlint.yml` and
  `.pre-commit-config.yaml`. Raise both together; `build.test.js` checks they
  agree.
- **CHANGELOG.md lists only what users of the extension notice**, under
  `[Unreleased]`, compared with the last released version: no entries for
  tests, tooling, CI, dependencies or refactoring, and none for fixes to
  features not yet released.
- **Comments explain why**, in plain sentences; every function has a JSDoc
  block with `@param` and `@returns`. Match the surrounding code.
- **Log through `log` (`src/helpers.js`)**, the OtterScript output channel,
  never `console`: `info` for what a user would want to see, `debug` for
  what helps with a bug report, `error` with the error itself (its stack).
- Add or update tests with every behavior change: unit tests in `test/unit/`
  (plain Node, a `vscode` stub), integration tests in `test/integration/`.
  A module's unit tests go in the test file named after it
  (`src/providers/hover.js` -> `test/unit/hover.test.js`). The one exception,
  `test/unit/properties.test.js` (fast-check), runs every provider on
  generated text; a crash, a range outside the document, a completion
  suggested twice or valid JSON reported as broken that it finds is a bug.
- **For a bug fix, write the test first**, run it, and see it fail for the
  reason reported before changing the code. A test that can't fail, such as
  one for a review finding that turns out to be wrong, is the sign to say so
  instead of changing code.

## OtterScript facts the code relies on

- Keywords, literals (`True`) and variable, module, argument and operation
  names are compared case-insensitively (`If`, `log-information`).
- A namespace is the `[ScriptNamespace]` an Inedo extension declares
  (`src/namespaces.js`); `null` means a built-in, optionally written
  `Core::Name`. `InedoCore::` is an extension's name, not a namespace, but Otter
  accepts it the same way (`hasPrefix`). BuildMaster's own `DB`, `Packages` and
  `System` are namespaces.
- Same-named operations of different namespaces (`DotNet::Build`,
  `DevEnv::Build`) are separate entries: look them up with
  `lookupOperation(name, namespace)`.
- The escape character is the backtick, so `"C:\Temp\"` is a whole string. A
  backslash escapes a quote only in a template's literal text, which is often
  JSON (`closesProseString`). An apostrophe after a letter is text, in code too.
- Tested in Otter: a `global` declaration after another statement and an `else`
  without its `if` are script errors. `=` in an `if` condition, `else if`,
  `If` and the same argument given twice are accepted.
- The grammar colors only lowercase keywords, on purpose: `If`, `Set` and
  `Call` start ordinary sentences in a template's text.
- An operation's output argument is written `Name => $variable`.
- Quick fixes: a fix is preferred (so **Fix All** applies it) only when it
  isn't a guess, such as when only the casing differs.
- Hover links an entry's page on docs.inedo.com (`docUrls`, by product). The
  generator keeps each page's path from Inedo's reference archives; never
  build these URLs from names, which don't match the pages
  (`DotNet::Build` is `dotnet/dotnet-build`).
- A `call` is checked against the module's declaration in the workspace. A
  module may also live only on the server, so one that isn't found is no
  problem in itself (`unknown-module` needs a similar name), and neither is
  anything while the workspace index is still being built (`listKnownModules`
  returns `null`).
- The formatter corrects indentation only. It leaves alone lines that start
  inside a string, text templates and scripts with unmatched brackets.
- Not yet known (open questions to ProGet): whether a module reads its
  caller's variables. `unused-variable` therefore checks nothing in a file
  that calls a module declared elsewhere, reads variables by name or runs
  other code that can read them.
- A text template's `<% %>` tag can write anything, so the JSON check
  (`src/json-check.js`) reports nothing right after one.

## Bugs that keep coming back

Reviews keep finding these. Check a change against them before committing it:

- **A template mistaken for a script.** `documentUsesTemplateTags` misses a
  template whose tags all follow a `#` or `//` or are in quotes, when its text
  looks like a script (a line ends with `;`). A check may live with that;
  anything that edits the text must not, as it would change what the template
  writes: ask `mayUseTemplateTags`.
- **Work repeated for every match.** A scan of the document, a list of all
  modules or a comparison with every name, inside a loop over calls or
  variables, takes seconds on a long file. Build a `Map` once
  (`createModuleLookup`), and limit how many names are compared
  (`createModuleSuggester`). Test it with `assertLinearTime`; Sanity measures
  coverage, which can make a tight loop over 20 times slower than here.
- **Old text from disk.** A file open in the editor may have unsaved changes,
  and the file watcher reports a save late: the open document's text wins
  (`indexModuleFile`).
- **Names matched too narrowly.** Module and argument names may hold `-` and
  `_`: `[A-Za-z][\w-]*`. The same name is matched in several places
  (diagnostics, quick fixes, completion): change them together.
- **Only the tidy layout tested.** Also try the call or bracket split over
  lines, a string or comment after an opening bracket, a quote or apostrophe
  that nothing closes, and the same argument twice.

## Pull requests and reviews

When asked on a pull request (`@claude ...`):

- Push your commits to the pull request's branch unless the request says
  otherwise. One commit per request, with a message that says what changed
  and why.
- For a code review (often Copilot's), check each finding against the code
  before changing anything. Fix the real ones, with a test each. Say plainly
  which findings are wrong, and why, instead of changing code to satisfy
  them.
- Reply with a short summary: what was fixed, what wasn't and why, and
  whether `npm run check` passed. Integration tests run in the Sanity workflow
  on the push; don't claim they passed.
- Don't resolve review threads, force-push, merge, or change
  `.github/workflows/publish.yml` or release settings.
