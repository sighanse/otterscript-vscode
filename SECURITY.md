# Security Policy

## Supported Versions

Only the latest published version gets security fixes.

## Verifying a Release

From version 0.7.0, each release package (`.vsix`) has a signed build
provenance attestation: a record, signed through GitHub, that the file was
built by this repository's publish workflow from the tagged commit. Download
the package from the GitHub release and check it with the
[GitHub CLI](https://cli.github.com):

```sh
gh attestation verify otterscript-vscode-<version>.vsix --repo sighanse/otterscript-vscode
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

The extension runs in VS Code's extension host. It doesn't run your scripts,
send data anywhere or make network requests of its own.

Examples of what to report:

- Unintended execution of code
- Data exposure or leakage
- Privilege escalation within the VS Code environment

Report other bugs and ideas as normal
[issues](https://github.com/sighanse/otterscript-vscode/issues).
