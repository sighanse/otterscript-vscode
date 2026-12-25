# OtterScript Language Extension

[![VS Marketplace](https://img.shields.io/badge/VS%20Marketplace-sighanse.otterscript--vscode-007ACC?logo=visualstudiocode&logoColor=white)](https://marketplace.visualstudio.com/items?itemName=sighanse.otterscript-vscode)
[![Open VSX](https://img.shields.io/open-vsx/v/sighanse/otterscript-vscode?label=Open%20VSX)](https://open-vsx.org/extension/sighanse/otterscript-vscode)
[![Build](https://github.com/sighanse/otterscript-vscode/actions/workflows/build.yml/badge.svg)](https://github.com/sighanse/otterscript-vscode/actions/workflows/build.yml)

Language support for OtterScript, the scripting language of Inedo's Otter, BuildMaster and ProGet: syntax highlighting, completion, hover documentation and signature help, diagnostics with quick fixes, module navigation, snippets, and checks for Adaptive Cards in Teams webhook templates.

![Writing OtterScript: snippets, completion, hover, signature help, and diagnostics fixed with quick fixes](images/demo.gif)

Not affiliated with or endorsed by [Inedo](https://inedo.com/).

[Otter](https://inedo.com/otter), [BuildMaster](https://inedo.com/buildmaster) and [ProGet](https://inedo.com/proget) are trademarks of [Inedo](https://inedo.com/).

## Background

This extension started as a learning project while implementing [custom webhook notification](https://docs.inedo.com/docs/proget/administration/proget-notifications-webhooks/proget-notifications-custom-webhook) in [ProGet](https://inedo.com/proget).

## Features

- Syntax highlighting, including namespaced operations (`ProGet::`, `Otter::`, `Windows::`)
- Hover documentation, completion and signature help for every function and operation in Inedo's Otter and BuildMaster reference, ProGet's notifier variables, and map/vector expressions, with a link to the entry's page in Inedo's documentation; inside an operation call, completion and hover for its argument names (`Copy-Files(To: ...)`); parameter names shown before a function call's arguments (`$Substring($x, Offset: 2)`)
- Diagnostics for common mistakes (see [the list of checks](#turning-individual-diagnostics-off)) — also for `$` expressions in a text template's literal output, such as `$ToJson(...)` in a webhook body, and for that output's JSON syntax
- Adaptive Card checks, triggered by a literal `"type": "AdaptiveCard"` object in a template: unknown types, values a property doesn't allow (`"weight": "bold"`), elements or properties newer than the card's `"version"`, `Action.ToggleVisibility` targets with no matching `"id"`, and Teams webhook mistakes such as a wrong `"contentType"` or `Action.Submit`. Completion inside the card offers `"type"` values, a property's allowed values and toggle targets. Based on the Adaptive Card 1.6 schema plus Teams-only elements; best-effort, not a full schema validation
- Quick fixes, plus a **Fix All Issues** command (`Ctrl+Shift+Alt+F`, `Cmd+Shift+Alt+F` on macOS); fixes that would cause a new problem, or that guess a name, are left to the lightbulb. To apply the same fixes on save, add `"editor.codeActionsOnSave": { "source.fixAll": "explicit" }` to your settings
- Create a missing module: with the cursor on the name in a `call` of a module that no file in the workspace declares, the lightbulb offers **Create module**, which declares it above the call with the call's arguments as its parameters, and puts the cursor in its body (not in text templates)
- Module navigation: hover on `call MyModule` (its declaration and comment), completion and signature help for its arguments, Go to Definition (F12, also to a module declared in another workspace file), Find All References (Shift+F12) and Rename (F2) across workspace files, CodeLens reference counts, Outline and breadcrumbs, and Go to Symbol in Workspace (`Ctrl+T`); completion of module names after `call`, from this file and the rest of the workspace
- Variables: a faded hint on a variable the file assigns but never reads; hover shows where one of the file's own variables gets its value (the assignment lines, or the module parameter, `foreach` or operation output it comes from) and how often it's used; completion of the ones the file uses, Go to Definition (F12) to where they're assigned, Rename (F2) everywhere in the file (strings included), and highlighting all occurrences of a variable (`$x`, `@list`, `%map`, `${my var}`) or module, with declarations and assignments marked as writes
- `with` blocks and `await`: completion of the directives (`retry`, `timeout`, `executionPolicy`, `async`, `lock`, `isolation`, `credentials`) and of `executionPolicy`'s values, hover on each, and checks for an unknown directive or a value it doesn't take; after `await`, completion of the file's `async` tokens, a hover listing the blocks it waits for, and a hint when no block in the file starts that token
- Format Document (`Shift+Alt+F`) and Format Selection: correct a script's indentation, and nothing else. Lines inside a string stay as they are, arguments you aligned by hand stay aligned, and text templates (`<% %>`) and scripts whose brackets don't match are left alone. To format on save, turn on VS Code's `editor.formatOnSave`
- Code folding via `#region` / `#endregion` and block structure
- Snippets for common patterns: `module`, `call`, `async` / `await`, `lock`, `forserver` and `foreachserver` blocks, and `teamscard`: a complete Teams webhook body with an Adaptive Card

## Status

In active development. Developed and tested mainly against **ProGet** — OtterScript is shared with Otter and BuildMaster, but their product-specific constructs are less tested. See the [CHANGELOG](https://github.com/sighanse/otterscript-vscode/blob/main/CHANGELOG.md) for release notes.

## What this extension does NOT do

- It does not execute OtterScript — diagnostics are static, best-effort pattern checks, not proof a script will run correctly; they prefer missing a problem over flagging correct code
- It does not connect to Otter, ProGet, or other Inedo services
- It fixes nothing on its own: fixes are only applied when you invoke a quick fix or **Fix All Issues**, or on save when you turn that on (see above)
- Its formatter corrects indentation only: it doesn't change spacing within a line, wrap lines or move braces

## Getting Started

Install **OtterScript Language Extension** from the Extensions view (`Ctrl+Shift+X`), then open any `.otter` or `.oscript` file. No configuration is required. Requires VS Code 1.85 or newer. It also works in VS Code for the Web, such as [vscode.dev](https://vscode.dev) and [github.dev](https://github.dev), and in Restricted Mode and virtual workspaces, since it never runs your scripts.

If hover or completion doesn't appear, check that the language mode in the status bar is OtterScript.

## Settings

All features are enabled by default and can be toggled individually:

- `otterscript.completion.enable` — completion suggestions
- `otterscript.signatureHelp.enable` — signature help for functions, operations and module calls
- `otterscript.hover.enable` — hover documentation
- `otterscript.codeLens.enable` — CodeLens reference counts above module declarations
- `otterscript.workspaceSymbols.enable` — modules in Go to Symbol in Workspace (`Ctrl+T`); cross-file module navigation works either way
- `otterscript.formatting.enable` — Format Document and Format Selection
- `otterscript.inlayHints.parameterNames` — parameter names before a function call's positional arguments, `$Substring($x, Offset: 2)` (VS Code's `editor.inlayHints.enabled` also turns all inlay hints off, or on only while you hold `Ctrl+Alt`)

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

Every diagnostic has a code, shown in the Problems panel, where it links to this section. Use
`otterscript.diagnostics.rules` to turn a check off (`"off"`) or change its
severity (`"error"`, `"warning"`, `"information"`, `"hint"`):

```jsonc
"otterscript.diagnostics.rules": {
  "unknown-operation": "off",
  "assignment-in-condition": "hint"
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
| `unknown-operation` | Unknown operation |
| `unknown-namespace` | Unknown `Namespace::` prefix |
| `too-many-arguments` | More arguments than the function accepts |
| `too-few-arguments` | Fewer arguments than the function requires |
| `missing-required-argument` | Operation call without a required argument, e.g. `Copy-Files` without `To` (a hint), or module call without a parameter that has no default (a warning) |
| `unknown-argument` | Operation argument name that looks like a typo of a documented one, e.g. `Fomr:` in `Copy-Files` (a hint), or any argument the called module doesn't declare (a warning) |
| `unknown-with-directive` | `with` directive that doesn't exist, e.g. `retyr=3` |
| `invalid-with-directive-value` | `with` directive value it doesn't take, e.g. `executionPolicy=sometimes`, or a missing one |
| `unknown-await-token` | `await name;` with no `with async=name` block in the file (a hint) |
| `template-unexpected-close` | `%>` with no matching `<%` |
| `template-unclosed` | `<%` that is never closed |
| `template-end-keyword` | `<% end %>` where `<% } %>` is required |
| `template-missing-brace` | Block tag such as `<% if ... %>` missing its `{` |
| `template-in-expression` | `<% %>` inside an unclosed OtterScript expression |
| `template-json-syntax` | A template whose output starts as JSON (a webhook body) but isn't valid JSON, e.g. a missing or extra comma (see below) |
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
`$ToJson($x)` counts as a value. It shows only the first problem, as a JSON
parser stops there, and none right after a tag, which may write the text
that makes it valid (a loop writing a comma before each element). Quick fixes
remove an extra comma, add a missing one, quote a property name and escape a
backslash.

## Reporting a problem

Open an [issue](https://github.com/sighanse/otterscript-vscode/issues) with
the steps that show the problem and, if you can, the extension's log: open
**View → Output**, pick **OtterScript**, set the level to **Debug** with the
gear (or **Developer: Set Log Level...**), make the problem happen again, and
copy what the log shows. It says which settings are in effect, how long each
file's check took, and any error.

## Contributing

Contributions are welcome — see [CONTRIBUTING.md](https://github.com/sighanse/otterscript-vscode/blob/main/CONTRIBUTING.md).
Report security issues as described in [SECURITY.md](https://github.com/sighanse/otterscript-vscode/blob/main/SECURITY.md).
This project follows the [Contributor Covenant Code of Conduct](https://github.com/sighanse/otterscript-vscode/blob/main/CODE_OF_CONDUCT.md)
and is licensed under the [MIT License](https://github.com/sighanse/otterscript-vscode/blob/main/LICENSE).
