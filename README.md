# OtterScript Language Extension

[![VS Marketplace](https://img.shields.io/badge/VS%20Marketplace-sighanse.otterscript--vscode-007ACC?logo=visualstudiocode&logoColor=white)](https://marketplace.visualstudio.com/items?itemName=sighanse.otterscript-vscode)
[![Open VSX](https://img.shields.io/open-vsx/v/sighanse/otterscript-vscode?label=Open%20VSX)](https://open-vsx.org/extension/sighanse/otterscript-vscode)
[![Build](https://github.com/sighanse/otterscript-vscode/actions/workflows/build.yml/badge.svg)](https://github.com/sighanse/otterscript-vscode/actions/workflows/build.yml)

Language support for OtterScript, the scripting language of Inedo's Otter, BuildMaster and ProGet: syntax highlighting, completion, hover documentation and signature help, diagnostics with quick fixes, module navigation, snippets, and checks for Adaptive Cards in Teams webhook templates.

![Writing OtterScript: snippets, completion, hover, signature help, and diagnostics fixed with quick fixes](images/demo.gif)

Not affiliated with or endorsed by [Inedo](https://inedo.com/).

[Otter](https://inedo.com/otter), [BuildMaster](https://inedo.com/buildmaster) and [ProGet](https://inedo.com/proget) are trademarks of [Inedo](https://inedo.com/).

## Background

This extension started as a learning project while implementing a [custom webhook notification](https://docs.inedo.com/docs/proget/administration/proget-notifications-webhooks/proget-notifications-custom-webhook) in ProGet.

## Features

### Editing

- **Syntax highlighting**, including namespaced operations (`ProGet::`, `Otter::`, `Windows::`)
- **Hover, completion and signature help** for every function and operation in Inedo's Otter and BuildMaster reference, ProGet's notifier variables, and map and vector expressions. Hover links to the entry's page in Inedo's documentation
- **Argument names**: completion and hover inside an operation call (`Copy-Files(To: ...)`), and inlay hints before a function's arguments (`$Substring($x, Offset: 2)`)
- **`with` blocks and `await`**: completion and hover for the directives (`retry`, `timeout`, `async`, ...), `executionPolicy`'s values and the file's `async` tokens
- **Snippets** for common patterns, such as `module`, `call`, `async` / `await`, `lock` and `foreachserver`. `teamscard` inserts a complete Teams webhook body with an Adaptive Card
- **Format Document** (`Shift+Alt+F`) and **Format Selection** correct a script's indentation. Lines inside a string and arguments you aligned by hand stay as they are. Text templates (`<% %>`) and scripts whose brackets don't match aren't formatted. To format on save, turn on VS Code's `editor.formatOnSave`
- **Folding** of blocks and of `#region` / `#endregion`

### Checks and fixes

- **Diagnostics** for common mistakes, in scripts and text templates (see [the list](#turning-individual-diagnostics-off)). In a template, they cover the code in `<% %>` tags, `$` expressions in the text, and the syntax of JSON output
- **Adaptive Card checks** in a template with a literal `"type": "AdaptiveCard"` object: unknown types, values a property doesn't allow, features newer than the card's `"version"`, and Teams webhook mistakes. Completion inside the card offers types, values and toggle targets. The checks use the Adaptive Card 1.6 schema plus Teams-only elements, but don't validate everything in it
- **Quick fixes**, and **Fix All Issues** (`Ctrl+Shift+Alt+F`, `Cmd+Shift+Alt+F` on macOS). Fix All leaves out fixes that guess a name or would cause a new problem. To apply it on save, add `"editor.codeActionsOnSave": { "source.fixAll": "explicit" }` to your settings
- **Create module**: a quick fix on a `call` of a module that no file in the workspace declares. It adds the module above the call, with the call's arguments as parameters. It isn't offered in text templates

### Navigation

- **Modules**: Go to Definition (F12), Find All References (Shift+F12) and Rename (F2) across workspace files, reference counts above declarations, Outline and breadcrumbs, and Go to Symbol in Workspace (`Ctrl+T`). `call` completes module names and arguments, and hover shows the module's declaration and comment
- **Variables**: Go to Definition, Rename and highlighting within the file, including in strings. Hover shows where a variable gets its value and how often it's used

## Status

In active development, and tested mainly with **ProGet**. OtterScript is shared with Otter and BuildMaster, but what only those products have is less tested. See the [CHANGELOG](https://github.com/sighanse/otterscript-vscode/blob/main/CHANGELOG.md) for release notes.

## Limitations

- It doesn't run OtterScript. The checks read the text only, so a script without problems can still fail. When in doubt, they stay silent
- It doesn't connect to Otter, ProGet, BuildMaster or other Inedo services
- The formatter doesn't change spacing within a line, wrap lines or move braces

## Getting Started

Install **OtterScript Language Extension** from the Extensions view (`Ctrl+Shift+X`) and open an `.otter` or `.oscript` file. It needs VS Code 1.85 or newer, and no configuration. It also works in VS Code for the Web ([vscode.dev](https://vscode.dev), [github.dev](https://github.dev)), in Restricted Mode and in virtual workspaces.

If hover or completion doesn't appear, check that the language mode in the status bar is OtterScript.

## Settings

These are all on by default:

- `otterscript.completion.enable`: completion suggestions
- `otterscript.signatureHelp.enable`: signature help for functions, operations and module calls
- `otterscript.hover.enable`: hover documentation
- `otterscript.codeLens.enable`: CodeLens reference counts above module declarations
- `otterscript.workspaceSymbols.enable`: modules in Go to Symbol in Workspace (`Ctrl+T`); cross-file module navigation works either way
- `otterscript.formatting.enable`: Format Document and Format Selection
- `otterscript.inlayHints.parameterNames`: parameter names before a function call's positional arguments, as in `$Substring($x, Offset: 2)`. VS Code's `editor.inlayHints.enabled` controls all inlay hints

`otterscript.product` (default `"any"`) is the Inedo product your scripts
run in: `ProGet`, `Otter` or `BuildMaster`. Completion then leaves out what
that product doesn't have, such as BuildMaster's release functions in a ProGet
notifier, and hover says so when you use one anyway. Where a function's
arguments differ between products (`$PackageProperty`), signature help and
parameter-name hints follow that product's form.

`otterscript.adaptiveCards.maxVersion` (default `"1.6"`) is the highest
Adaptive Card version the host that shows your cards supports. Lower it if
your cards go to an older host.

### Turning individual diagnostics off

Every diagnostic has a code, shown in the Problems panel. Use
`otterscript.diagnostics.rules` to turn a check off (`"off"`) or change its
severity (`"error"`, `"warning"`, `"information"`, `"hint"`):

```jsonc
"otterscript.diagnostics.rules": {
  "unknown-operation": "off",
  "missing-required-argument": "warning"
}
```

Each diagnostic's lightbulb menu also offers **Turn off '&lt;code&gt;' diagnostics**,
which adds the `"off"` entry to your workspace settings (or user settings
when no folder is open).

| Code | Flags |
| --- | --- |
| `unbalanced-symbol` | Unclosed or unexpected `{` `}`, `(` `)` or `[` `]` |
| `missing-dollar` | A variable in a condition without its `$` |
| `assignment-in-condition` | `=` in a condition, where `==` is clearer (a hint) |
| `invalid-operator` | `&` or `\|` where `&&` or `\|\|` is required |
| `incorrect-for-usage` | `for` used as a loop (use `foreach`) |
| `misplaced-global` | `global $x = 1;` after another statement or in a block, which is a script error |
| `nested-lock` | `with lock` inside another `with lock` block, which ends the run with an error |
| `break-outside-loop` | `break` or `continue` with no `foreach` around it |
| `orphaned-block` | `else` without an `if` block right before it, or `catch` without a `try` block, which is a script error |
| `duplicate-map-key` | The same key twice in a `%(...)` map |
| `duplicate-module` | Two modules with the same name in one file |
| `unknown-module` | `call` of a module that no file in the workspace declares, when one has a similar name, e.g. `call Deplyo` with a module `Deploy` (a hint) |
| `unused-variable` | A variable the file assigns but never reads, shown faded (see below) |
| `unknown-scalar-function` | Unknown `$Name(...)` function |
| `unknown-vector-function` | Unknown `@Name(...)` function |
| `unknown-map-function` | Unknown `%Name(...)` function |
| `unknown-operation` | Unknown operation, e.g. `Copy-Fils` |
| `unknown-namespace` | Unknown `Namespace::` prefix |
| `too-many-arguments` | More arguments than the function accepts |
| `too-few-arguments` | Fewer arguments than the function requires |
| `missing-required-argument` | Operation call without a required argument, e.g. `Copy-Files` without `To` (a hint), or module call without a parameter that has no default (a warning) |
| `unknown-argument` | Operation argument name that looks like a typo of a documented one, e.g. `Fomr:` in `Copy-Files` (a hint), or any argument the called module doesn't declare (a warning) |
| `unknown-with-directive` | `with` directive that doesn't exist, e.g. `retyr=3` |
| `invalid-with-directive-value` | `with` directive with a missing value or one it doesn't take, e.g. `executionPolicy=sometimes` |
| `unknown-await-token` | `await name;` with no `with async=name` block in the file (a hint) |
| `template-unexpected-close` | `%>` with no matching `<%` |
| `template-unclosed` | `<%` that is never closed |
| `template-end-keyword` | `<% end %>` where `<% } %>` is required |
| `template-missing-brace` | Block tag such as `<% if ... %>` missing its `{` |
| `template-in-expression` | `<% %>` inside an unclosed OtterScript expression |
| `template-json-syntax` | JSON output, such as a webhook body, that isn't valid JSON, e.g. a missing or extra comma (see below) |
| `adaptivecard-missing-version` | Adaptive Card without a `"version"` |
| `adaptivecard-unknown-type` | Unrecognized Adaptive Card `"type"` |
| `adaptivecard-invalid-value` | Card property value that isn't allowed, e.g. `"weight": "bold"` |
| `adaptivecard-version-too-low` | Card element, action or property newer than the card's `"version"` |
| `adaptivecard-version-too-high` | Card `"version"` newer than `otterscript.adaptiveCards.maxVersion` |
| `adaptivecard-templating-keyword` | Adaptive Card Templating key (`"$data"`, `"$when"`, ...) that OtterScript expands |
| `adaptivecard-unknown-target` | `Action.ToggleVisibility` target that no element in the card has as its `"id"` |
| `adaptivecard-duplicate-id` | `"id"` that another element in the card already has |
| `adaptivecard-content-type` | Teams message attachment without the Adaptive Card `"contentType"` |
| `adaptivecard-webhook-submit` | `Action.Submit` in a Teams message (webhooks don't support it) |

Module calls are checked against the module's declaration in the same file or
another `.otter` or `.oscript` file in the workspace. Calls that name a raft
(`call Raft::Name`), and modules declared more than once, aren't checked.

`unused-variable` leaves out global variables, module parameters, `foreach`
loop variables and the product's own variables. It checks nothing in a file
that reads variables by name (`$GetVariableValue`, `$Eval`, ...), runs other
code that can read them (`Apply-Template`, `PSCall`, `OSExec`, ...), or calls a
module declared in another file, as that code may read them.

`template-json-syntax` checks what a template writes outside its `<% %>`
tags when that starts with `{` or `[`. An OtterScript expression such as
`$ToJson($x)` counts as a value. It shows only the first problem, and none
right after a tag, which may write the missing text, such as a comma.

## Reporting a problem

Open an [issue](https://github.com/sighanse/otterscript-vscode/issues) with
the steps that show the problem and, if you can, the extension's log: open
**View → Output**, pick **OtterScript**, set the level to **Debug** with the
gear (or **Developer: Set Log Level...**), make the problem happen again, and
copy what the log shows.

## Contributing

Contributions are welcome: see [CONTRIBUTING.md](https://github.com/sighanse/otterscript-vscode/blob/main/CONTRIBUTING.md).
Report security issues as described in [SECURITY.md](https://github.com/sighanse/otterscript-vscode/blob/main/SECURITY.md).
This project follows the [Contributor Covenant Code of Conduct](https://github.com/sighanse/otterscript-vscode/blob/main/CODE_OF_CONDUCT.md)
and is licensed under the [MIT License](https://github.com/sighanse/otterscript-vscode/blob/main/LICENSE).
