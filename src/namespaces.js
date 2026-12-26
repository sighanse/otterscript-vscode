// @ts-check
/**
 * @fileoverview The valid OtterScript namespace prefixes. Its own module so
 * that scripts/update-inedo-reference.js can read it without loading
 * language-data.js, which loads the data that script generates. language-data.js
 * re-exports it.
 */

/**
 * The set of valid OtterScript namespace prefixes: `Core` (the built-in engine
 * namespace — every unqualified operation/function may optionally be written as
 * `Core::Name`) plus every first-party extension's declared `[ScriptNamespace]`
 * token, verified against Inedo source (github.com/Inedo/inedox-*). A value here
 * is never a typo, so the `unknown-namespace` diagnostic never flags a
 * legitimate prefix.
 *
 * A `DocEntry.namespace` is either `null` (no `[ScriptNamespace]` on the class
 * or its assembly — the common case; such constructs are `Core::` built-ins and
 * are shown without a namespace) or one of the tokens below. NOTE: an extension's
 * name is not a namespace, and isn't listed here — the InedoCore extension
 * declares only `Files`, `HTTP`, `Network`, `ProGet`, `UPack`, `Otter`. Its
 * name can be written before an operation all the same: see
 * {@link isBuiltInPrefix}.
 *
 * Also `DB`, `Packages` and `System`, which no public source declares but
 * BuildMaster's generated operation reference shows on its own,
 * closed-source operations (`DB::Backup-Database`, `Packages::Attach-Package`,
 * `System::Backup-Application`). Where a construct declares no namespace,
 * that reference prints its extension's name -- one name for the whole
 * extension (`InedoCore::`) -- so three different prefixes on one product's
 * operations are their declared namespaces, not that fallback.
 *
 * Single source of truth for diagnostics, the docs-table check in the tests, the grammar sync
 * check, and any namespace-aware editor feature.
 *
 * `Object.freeze` does not stop `Set.prototype.add`; read-only-ness is enforced
 * by the `ReadonlySet` type under `// @ts-check`, not at runtime.
 *
 * @type {ReadonlySet<string>}
 */
const NAMESPACES = Object.freeze(
  new Set([
    // -- Built-in engine namespace (optional prefix for any unqualified name)
    "Core",
    // -- Every [ScriptNamespace] declared in Inedo's public extensions
    //    (github.com/Inedo/inedox-*, all 42 scanned 2026-10-02), by repository.
    //    Names are matched case-insensitively (inedox-scripting also declares
    //    "python").
    "Files", "HTTP", "Network", "ProGet", "UPack", "Otter", // inedox-inedocore
    "Windows", "IIS", "Firewall",                           // inedox-windows
    "DotNet", "DevEnv", "MSBuild", "NuGet", "WindowsSDK",   // inedox-dotnet (DotNet/MSBuild also inedox-windowssdk)
    "Scripting", "PowerShell", "Linux",                     // inedox-scripting (Linux also inedox-linux)
    "Python", "Pip",                                        // inedox-python
    "Artifactory",                                          // inedox-artifactory
    "AWS",                                                  // inedox-aws
    "Azure",                                                // inedox-azure
    "AzureDevOps",                                          // inedox-azuredevops
    "Bitbucket",                                            // inedox-bitbucket
    "Chocolatey",                                           // inedox-chocolatey
    "Docker",                                               // inedox-docker
    "FTP",                                                  // inedox-ftp
    "Git",                                                  // inedox-git
    "Gitea",                                                // inedox-gitea
    "GitHub",                                               // inedox-github
    "GitLab",                                               // inedox-gitlab
    "GoogleCloud",                                          // inedox-googlecloud
    "Java",                                                 // inedox-java
    "Jenkins",                                              // inedox-jenkins
    "Jira",                                                 // inedox-jira
    "Kubernetes",                                           // inedox-kubernetes
    "Loupe",                                                // inedox-loupe
    "Mercurial",                                            // inedox-mercurial
    "nginx",                                                // inedox-nginx
    "npm",                                                  // inedox-node
    "NUnit",                                                // inedox-nunit
    "PHP", "Composer",                                      // inedox-php
    "SqlServer",                                            // inedox-sqlserver
    "TeamCity",                                             // inedox-teamcity
    "TFS",                                                  // inedox-tfs
    "YouTrack",                                             // inedox-youtrack
    // -- BuildMaster's own operations (closed source; see above)
    "DB", "Packages", "System",
  ])
);

/**
 * The prefixes, lower-cased, of operations that declare no namespace: `Core`,
 * and the name of the extension most of them come from, which Inedo's
 * documentation writes (`InedoCore::Exec`, `InedoCore::Send-Email`) and Otter
 * accepts.
 *
 * @type {ReadonlySet<string>}
 */
const BUILT_IN_PREFIXES = new Set(["core", "inedocore"]);

/**
 * Whether a prefix names the operations that declare no namespace.
 *
 * @param {string} prefix - What stands before `::`, in any casing
 * @returns {boolean}
 */
function isBuiltInPrefix(prefix) {
  return BUILT_IN_PREFIXES.has(prefix.toLowerCase());
}

/**
 * Whether an operation can be written behind a prefix.
 *
 * @param {{ namespace: string | null }} doc
 * @param {string} prefix - What stands before `::`, in any casing
 * @returns {boolean}
 */
function hasPrefix(doc, prefix) {
  return doc.namespace === null ? isBuiltInPrefix(prefix) : doc.namespace.toLowerCase() === prefix.toLowerCase();
}

module.exports = { NAMESPACES, hasPrefix, isBuiltInPrefix };
