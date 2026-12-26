# Contributing

Thanks for your interest in contributing to OtterScript Language Extension for VS Code!

Contributions are welcome and appreciated.

## Guidelines

- Keep changes focused and scoped to a single concern
- Update documentation where relevant
- Test changes in VS Code before submitting
- Use the pull request template when submitting PRs

## Development

Requires Node.js 22.22.2 or newer on the 22 line, or 24.15 or newer: the
JSDoc lint plugin needs it, and the packaging tool (`@vscode/vsce`) needs
22. CI uses the version in `.nvmrc` (24).

```sh
npm install       # dev dependencies
npm run check     # ESLint + JSDoc type-check + grammar/language-data sync
                  # + generated-data checks + a CHANGELOG section for the
                  # version in package.json + bundle contents + unit tests
npm test          # unit tests only (node:test)
npm run test:cov  # unit tests with coverage of src/; fails below the line,
                  # branch and function limits in package.json (Sanity runs it)
npm run lint      # ESLint only
npm run lint:fix  # ESLint, fixing what it can
npm run build              # bundle src/ (scripts/build.js) into
                           # dist/extension.js for the desktop and
                           # dist/web/extension.js for the browser, with source
                           # maps (F5 and the tests build first; packaging
                           # builds without them, `npm run bundle`)
npm run test:integration   # integration tests in real VS Code (see below)
npm run test:web           # web tests in VS Code for the Web (see below)
npm run package            # build the .vsix, to install and try locally
                           # (Extensions view > ... > Install from VSIX)
npm run check:vsix         # check the .vsix: exactly the files the
                           # extension needs, this version, and bundles that
                           # activate (Sanity and publishing run it too)
npm run update:cards       # re-download the Adaptive Card schema and regenerate
                           # src/adaptivecard-data.js
npm run update:reference   # re-download Inedo's function/operation reference,
                           # regenerate src/inedo-reference-data.js and the
                           # grammar's name lists
npm run update:grammar     # regenerate the grammar's name lists only
```

### Project layout

Plain JavaScript (CommonJS), type-checked from its JSDoc, bundled by esbuild
into `dist/extension.js` (desktop) and `dist/web/extension.js` (VS Code for
the Web).

- `src/extension.js`: activation, settings, and when the diagnostics run.
  It and everything in `src/` use only the `vscode` API, with no Node
  built-ins or npm packages, so the same code runs in VS Code for the Web;
  `npm run check` fails otherwise. Its type check (`jsconfig.json`) and lint
  only know the globals both runtimes have, so `process` or `Buffer` is an
  error in the editor too
- `src/providers/`: one module per group of language features (completion,
  hover, signature help, inlay hints, navigation, workspace symbols, quick
  fixes)
- `src/diagnostics.js`, `src/adaptivecard.js` and `src/json-check.js` (a
  template's JSON output): the checks
- `src/scanner.js`: text scanning (strings, comments, template tags). It must
  stay free of `vscode` imports; ESLint enforces it, also for
  `src/json-view.js` and `src/json-check.js`, the same kind of layer for JSON
  in templates
- `src/document-index.js`: per-document caches built on the scanner
- `src/language-data.js`: the hand-written docs tables, merged with Inedo's
  generated reference (`src/inedo-reference*.js`)
- `src/helpers.js`: settings, logging and the hover and completion builders
- `test/unit/`, `test/integration/`, `test/web/`: the tests (see below);
  `scripts/`: the build (`build.js`), and the generators and checks
  `npm run` calls

Some files are generated; `npm run check` fails when one is out of date:

- `src/adaptivecard-data.js`, by `scripts/update-adaptivecard-data.js` from
  the saved schema in `scripts/adaptive-card-schema.json`. The script also
  holds the Teams-only types and values that Microsoft's schema leaves out.
- `src/inedo-reference-data.js`, by `scripts/update-inedo-reference.js` from
  the saved reference in `scripts/inedo-reference.json` (Inedo's Otter and
  BuildMaster function/operation reference). The script also holds the
  namespace corrections. The file is compact (no derivable fields);
  `src/inedo-reference.js` expands it into docs entries. An operation whose
  name another namespace also uses (`DevEnv::Build`, `DotNet::Build`) has one
  entry per namespace: the first in `operationDocs`, the others in
  `operationVariants`; look operations up with `lookupOperation(name,
  namespace)` and their arguments with `operationArguments`. Hand-written entries
  in `src/language-data.js` win over generated ones, so better docs or
  ProGet's meaning go there. Each entry keeps its page on docs.inedo.com,
  which hover links to; after `npm run update:reference`, run
  `node scripts/update-inedo-reference.js --check-links` to request every
  linked page (not part of `npm run check`, as it needs Inedo's site).
- The function and operation name lists in
  `syntaxes/otterscript.tmLanguage.json`, by
  `scripts/check-language-sync.js --write` from the tables in
  `src/language-data.js`. After adding an entry there, run
  `npm run update:grammar`.

Optionally, install the [pre-commit](https://pre-commit.com) hooks once with
`pre-commit install`. Each commit then gets the file, Markdown, workflow
(actionlint, and zizmor's security audit) and ESLint checks, and each push
runs `npm run check`. The hook tools install themselves on first use
(actionlint is built with Go and zizmor installed with Python, which
pre-commit downloads if they aren't installed), so the first commit is slow.
The Pre-commit workflow runs the file checks on every pull request, for
whoever hasn't installed the hooks.
The hooks are pinned to commits. Dependabot opens a weekly pull request when
they have new releases; `pre-commit autoupdate --freeze` updates them by hand.
zizmor's version is also in `.github/workflows/actionlint.yml`, which
Dependabot doesn't update: raise it in the same pull request, or
`build.test.js` fails.

Press <kbd>F5</kbd> in VS Code to build the bundle and launch an Extension
Development Host with this repo loaded as the test workspace. The same checks
run in CI (`.github/workflows/sanity.yml`) on every pull request.

### Tests

Every change in behavior comes with tests:

- Unit tests (`test/unit/`, Node's `node:test`) for the logic. A module's
  tests go in the file named after it (`src/providers/hover.js` ->
  `test/unit/hover.test.js`). They load `test/vscode-stub.js`, which stands
  in for the `vscode` module; `test/unit/fake-document.js` makes documents
  and `test/unit/fake-workspace.js` a workspace with files and open
  documents. Replace a stub member with `stubProperty`, which puts it back
  when the test ends.
- `test/unit/properties.test.js` runs the checks and every provider on
  documents [fast-check](https://fast-check.dev/) generates, checking what
  must hold for any text: no crash, ranges inside the document, no
  completion suggested twice, Fix All adding no errors, time linear in the
  length, and no JSON problem reported in valid JSON a template writes. A
  failure prints the smallest
  input it found. The seed is fixed; `FC_SEED=<n> FC_RUNS=<n> node --test
  test/unit/properties.test.js` tries others.
- For a bug fix, write the test first and see it fail for the reason
  reported, then fix the code.
- Sanity fails when the unit tests cover less of `src/` than the limits in
  `package.json`'s `test:cov`.

### Everything at once

`npm run check:all` runs `npm run check`, the integration tests on both VS Code
versions and the web tests at the same time, in well under a minute once
everything is downloaded, and prints the output of what fails. It needs what
the two sections below describe, and `xvfb` on Linux without a display.

### Integration tests

`npm run test:integration` runs `test/integration/` inside real VS Code, once on
the oldest version `engines.vscode` in `package.json` allows (1.85) and once on
current stable. The first run downloads each version into `.vscode-test/`
(about 130 MB each). To run just one:

```sh
npm run test:integration -- --label minimum   # or: --label stable
```

Sanity runs both on Linux. On Windows it runs current stable, and the unit
tests (the `windows` job).

To debug them, pick **Extension Tests** in the Run and Debug view. With the
[Extension Test Runner](https://marketplace.visualstudio.com/items?itemName=ms-vscode.extension-test-runner)
extension installed, they also appear in the Testing view.

### Web tests

`npm run test:web` runs `test/web/` in VS Code for the Web (current stable)
in headless Chromium, with `test/integration/workspace` as the workspace,
to check that the browser bundle loads and its features work there. They
cover each kind of feature once; the integration tests cover them in depth.
The first run downloads VS Code for the Web into `.vscode-test-web/`; the
browser comes from Playwright: install it once with
`npx playwright install --only-shell chromium`.

To try the browser bundle by hand, pick **Run Web Extension** in the Run and
Debug view.

### Benchmark

`npm run benchmark` compares the speed of `src/` with `origin/main`'s, both
timed on your machine (`npm run benchmark -- <commit>` for another commit), and
prints a table; it takes about a minute. The **Benchmark** workflow does the
same on a pull request that changes `src/`. A case at least 1.3 times slower
gets a warning, not a failure: a new check costs time, but it should be a cost
you know about.

The unit tests' time limits are for something else: they catch a check that
takes time growing with the square of its input.

## Commit messages

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/):
a type, then what changed (`feat: hover for with directives`,
`fix: ...`, `test: ...`, `docs: ...`, `refactor: ...`, `ci: ...`,
`build: ...`), and a body that says why.

## Changelog

Add each user-visible change under `## [Unreleased]` in `CHANGELOG.md` (Added,
Changed, Fixed or Removed), written for people who use the extension. Leave
out what they can't notice: dependency updates, tooling, tests, CI and
refactoring.

## Asking Claude on a pull request

The repository owner and collaborators can mention `@claude` in a pull
request or issue comment, a review comment or a review, such as
`@claude address Copilot's latest review`. The **Claude** workflow
(`.github/workflows/claude.yml`) then runs Claude Code, which follows
[CLAUDE.md](CLAUDE.md): it checks each finding, pushes its fixes to the pull
request's branch (unless the comment says otherwise), and replies with what it
did. Nothing runs without a mention. The workflow needs the Claude GitHub App
and a `CLAUDE_CODE_OAUTH_TOKEN` repository secret (`claude setup-token`).

## Releasing

1. Bump `version` in `package.json` (`npm version <patch|minor|major> --no-git-tag-version`)
   and turn `[Unreleased]` in `CHANGELOG.md` into the version and date
   (`## [0.7.0] - 2026-10-05`). That section becomes the GitHub release's
   notes; `npm run check` fails until the version has one.
2. Merge to `main` through a pull request.
3. Run the **Publish Extension** workflow on `main`, first with **Dry run**
   ticked if the workflow or the stores' setup changed: that does everything
   except attesting, publishing, tagging and releasing, and with Entra ID set
   up (below) also checks that the sign-in may publish. A dry run on another
   branch only builds and checks the package.

   The workflow checks and packages the extension once and checks the package
   (`npm run check:vsix`). After approval in the `release` environment, a
   second job publishes that package to the Visual Studio Marketplace and
   Open VSX, then tags the commit `v<version>` and creates a GitHub release
   with the package attached and the version's CHANGELOG section as its notes.
   A run that failed half-way can be run again: a store that already has the
   version is skipped. Once the GitHub release exists, the workflow refuses the
   version, as `version` in `package.json` wasn't raised.

   For now the Marketplace is published to by hand: while the `release`
   environment's `AZURE_CLIENT_ID` and `AZURE_TENANT_ID` variables aren't set,
   the workflow skips the Marketplace with a warning, so upload the package
   from the GitHub release to the Marketplace yourself. The run is green all
   the same; the summary on its page says which stores got the release.
   To let the workflow publish there, sign it in with Microsoft Entra ID
   (no stored secret; the Marketplace's personal access tokens stopped
   working on 2026-12-01):
   1. In Microsoft Entra ID, register an app and add a federated credential:
      GitHub Actions, this repository, entity type *Environment*, `release`.
   2. Add the app to the `sighanse` publisher on the
      [Marketplace's management page](https://marketplace.visualstudio.com/manage)
      as a **Contributor**; signing in alone doesn't allow publishing.
   3. Set the app's client ID and the tenant ID as the `AZURE_CLIENT_ID` and
      `AZURE_TENANT_ID` variables (not secrets) of the `release` environment.
   4. Optionally, check the sign-in locally after `az login` as that app:
      `npx vsce verify-pat --azure-credential sighanse`.
4. Check the release package's build provenance (see
   [SECURITY.md](SECURITY.md)):
   `gh attestation verify otterscript-vscode-<version>.vsix --repo sighanse/otterscript-vscode`.

## Questions

Ask in [Discussions](https://github.com/sighanse/otterscript-vscode/discussions)
if you're unsure about a change.
