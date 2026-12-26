# Security Policy

## Supported Versions

Only the latest published version gets security fixes.

## Verifying a Release

From version 0.7.0, each release package (`.vsix`) has a signed attestation
that this repository's publish workflow built it. Download the package from the
[GitHub release](https://github.com/sighanse/otterscript-vscode/releases), or
for 0.8.0 and 0.9.0, whose releases have no package, from
[Open VSX](https://open-vsx.org/extension/sighanse/otterscript-vscode). Then
check it with the [GitHub CLI](https://cli.github.com):

```sh
gh attestation verify <file>.vsix --repo sighanse/otterscript-vscode
```

## Reporting a Vulnerability

Report it privately: open the repository's
[Security tab](https://github.com/sighanse/otterscript-vscode/security) and
choose **Report a vulnerability**. Please don't disclose it publicly before
it's fixed.

Include:

- What the issue is
- Steps to reproduce it
- Your VS Code version, extension version and any relevant settings

## Scope

The extension only reads and edits text. It doesn't run your scripts, send data
anywhere or make network requests of its own. Report it if, for example,
opening, hovering or checking a file:

- Runs code or a command
- Loads something from the network or sends data
- Reads or changes files outside the workspace

Report other bugs and ideas as normal
[issues](https://github.com/sighanse/otterscript-vscode/issues).
