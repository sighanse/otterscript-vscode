// @ts-check
/**
 * @fileoverview OtterScript Language Extension entry point.
 *
 * RESPONSIBILITIES
 * 1. Register the language features, each in its own module under
 *    src/providers/ (completion, hover, signature help, inlay hints, quick
 *    fixes, navigation, workspace symbols)
 * 2. Schedule diagnostics runs (the checks themselves live in diagnostics.js)
 * 3. Keep settings, diagnostics and the workspace index current as documents
 *    and settings change
 *
 * DESIGN PRINCIPLES
 * - language-data.js, scanner.js, json-check.js and json-view.js are
 *   vscode-free (plain data / plain text)
 * - Each provider module receives what it needs from here (the live settings,
 *   the workspace module index, a way to re-run diagnostics) instead of
 *   reaching for shared globals; reusable logic that builds vscode objects
 *   lives in helpers.js / document-index.js / diagnostics.js / adaptivecard.js
 *
 * DOCUMENTATION
 * @author Sigurd Hansen <sigurd.hansen@gmail.com>
 * @license MIT
 * @see src/providers/ - One module per group of language features
 * @see src/language-data.js - Plain data documentation module
 * @see src/helpers.js - Settings, logger, timers, docs tables, hover/completion builders
 * @see src/document-index.js - Per-document module, variable and string/comment indexes
 * @see src/scanner.js - vscode-free text scanning (strings, comments, template tags)
 * @see src/diagnostics.js - Diagnostic checks and rules
 * @see src/adaptivecard.js - Adaptive Card checks for template JSON bodies
 * @see src/json-check.js - JSON syntax check of a template's output
 * @see package.json - Extension manifest and configuration schema
 * @see syntaxes/otterscript.tmLanguage.json - TextMate grammar (syntax highlighting)
 * @see snippets/otterscript.json - Snippets for structural templates only
 * @see {@link https://github.com/sighanse/otterscript-vscode} - GitHub repository
 */

// -- VS Code Extension API
const vscode = require("vscode");
const { updateDiagnostics } = require("./diagnostics");

const {
  log,
  getOutputChannel,
  clearTimerForUri,
  loadConfig,
  scheduleTimerForUri,
} = require("./helpers");
const { callsOtherModules, clearDocumentCaches } = require("./document-index");

// -- Language features
const { registerCodeActions } = require("./providers/code-actions");
const { registerCompletion } = require("./providers/completion");
const { registerFormatting } = require("./providers/formatting");
const { registerHover } = require("./providers/hover");
const { registerInlayHints } = require("./providers/inlay-hints");
const { registerNavigation } = require("./providers/navigation");
const { registerSignatureHelp } = require("./providers/signature-help");
const { registerWorkspaceSymbols } = require("./providers/workspace-symbols");

/** @type {Map<string, ReturnType<typeof setTimeout>>} */
const diagnosticTimers = new Map();

// ============================================================
// ACTIVATION
// ============================================================

/**
 * Called by VS Code when a workspace has an OtterScript file or one is
 * opened (package.json `activationEvents`): registers everything and checks
 * the documents already open.
 *
 * @param {vscode.ExtensionContext} context
 * @returns {void}
 */
function activate(context) {
  const pkg = context.extension.packageJSON;
  const extensionName = pkg.displayName || pkg.name;
  const version = pkg.version;

  log.info(`${extensionName} v${version} activated`);

  // -- Settings. One object, shared with every provider module and updated
  //    in place by the settings listener below (SETTINGS CHANGES), so a
  //    provider always reads the current value.
  /** @type {import("./helpers").Settings} */
  const settings = loadConfig();
  /** @returns {string} */
  const describeSettings = () =>
    `completion=${settings.completionEnabled}, hover=${settings.hoverEnabled}, ` +
    `signatureHelp=${settings.signatureHelpEnabled}, codeLens=${settings.codeLensEnabled}, ` +
    `workspaceSymbols=${settings.workspaceSymbolsEnabled}, formatting=${settings.formattingEnabled}`;
  log.info(`Settings loaded: ${describeSettings()}`);

  // ============================================================
  // DIAGNOSTICS
  // ============================================================
  // The checks live in diagnostics.js (see there for the full list); this
  // only decides when they run: on open and save at once, on edits after a
  // 400 ms pause, and on demand (quick fixes, Fix All, settings changes).

  const diagnostics = vscode.languages.createDiagnosticCollection("otterscript");

  const workspaceSymbols = registerWorkspaceSymbols(settings);

  /**
   * Checks a document now, leaving a pending debounced run (which also
   * re-indexes its modules) for later.
   *
   * @param {vscode.TextDocument} document
   * @returns {void}
   */
  const checkDocument = (document) => updateDiagnostics(document, diagnostics, settings, workspaceSymbols.listKnownModules);

  /**
   * Checks a document now, cancelling any pending debounced run for it.
   *
   * @param {vscode.TextDocument} document
   * @returns {void}
   */
  const runDiagnostics = (document) => {
    clearTimerForUri(diagnosticTimers, document.uri);
    checkDocument(document);
  };

  // A module that appears, goes or changes in one file changes what's wrong
  // with the calls of it in the others.
  workspaceSymbols.onModulesChanged(() => {
    for (const document of vscode.workspace.textDocuments) {
      if (document.languageId === "otterscript" && callsOtherModules(document)) checkDocument(document);
    }
  });

  // ============================================================
  // LANGUAGE FEATURES
  // ============================================================

  context.subscriptions.push(
    diagnostics,
    ...registerCodeActions(settings, diagnostics, runDiagnostics, workspaceSymbols.listKnownModules),
    ...registerCompletion(settings, workspaceSymbols.listModules),
    ...registerFormatting(settings),
    ...registerHover(settings, workspaceSymbols.listModules),
    ...registerInlayHints(settings),
    ...registerNavigation(settings, workspaceSymbols),
    ...registerSignatureHelp(settings, workspaceSymbols.listModules),
    ...workspaceSymbols.disposables,
  );

  // ============================================================
  // SETTINGS CHANGES
  // ============================================================
  // The one listener for `otterscript.*` settings: reloads them all at once
  // (the providers read the shared object, so they see the change at once),
  // then re-runs diagnostics in every open file when the rules or the
  // Adaptive Card version limit changed, so those apply without an edit.
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(e => {
      if (!e.affectsConfiguration("otterscript")) return;
      Object.assign(settings, loadConfig());
      log.info(`Settings reloaded: ${describeSettings()}`);

      if (e.affectsConfiguration("otterscript.diagnostics.rules") ||
          e.affectsConfiguration("otterscript.adaptiveCards.maxVersion")) {
        for (const document of vscode.workspace.textDocuments) runDiagnostics(document);
      }
    })
  );

  // ============================================================
  // DOCUMENT EVENTS
  // ============================================================
  // Run initial diagnostics for files that were open before the extension
  // activated; without this, they'd show nothing until edited or reopened.
  vscode.workspace.textDocuments.forEach(runDiagnostics);

  context.subscriptions.push(
    // -- Output channel used for logging
    getOutputChannel(),

    // -- After a pause in typing, re-run diagnostics and refresh the
    //    document's entry in the workspace module index, so Go to Symbol in
    //    Workspace follows unsaved edits (an added, renamed or removed module)
    //    without waiting for a save.
    vscode.workspace.onDidChangeTextDocument(e => {
      if (e.document.languageId !== "otterscript") return;
      scheduleTimerForUri(diagnosticTimers, e.document.uri, 400, () => {
        checkDocument(e.document);
        workspaceSymbols.setModuleIndexEntry(e.document.uri, e.document.getText());
      });
    }),

    // -- Run diagnostics when a file is opened after activation, and index
    //    its modules for Go to Symbol in Workspace
    vscode.workspace.onDidOpenTextDocument(document => {
      runDiagnostics(document);
      if (document.languageId === "otterscript") {
        workspaceSymbols.setModuleIndexEntry(document.uri, document.getText());
      }
    }),

    // -- Re-run diagnostics (and refresh the module index) on save. The change
    //    handler above is debounced, so this gives an immediate refresh on
    //    explicit/auto save and covers a save that reconciles the buffer with
    //    on-disk changes.
    vscode.workspace.onDidSaveTextDocument(document => {
      if (document.languageId === "otterscript") {
        runDiagnostics(document);
        workspaceSymbols.setModuleIndexEntry(document.uri, document.getText());
      }
    }),

    // -- Clean up diagnostics and per-document caches when a file is closed.
    vscode.workspace.onDidCloseTextDocument(doc => {
      // A file stays in the index (it's still on disk, or in the virtual
      // workspace), but its entry came from the live buffer, so re-read it:
      // closing without saving must drop unsaved module declarations. An
      // untitled document's entry goes with it.
      if (doc.uri.scheme === "untitled") workspaceSymbols.removeModuleIndexEntry(doc.uri);
      else if (doc.languageId === "otterscript") void workspaceSymbols.indexModuleFile(doc.uri);
      diagnostics.delete(doc.uri);
      clearDocumentCaches(doc.uri);
      clearTimerForUri(diagnosticTimers, doc.uri);
    }),
  );
}

// ============================================================
// DEACTIVATION
// ============================================================
/**
 * Called when the extension is disabled or VS Code shuts down: cancels any
 * pending debounced diagnostics runs. Everything registered in
 * `context.subscriptions` is disposed by VS Code itself.
 *
 * @returns {void}
 */
function deactivate() {
  for (const timer of diagnosticTimers.values()) {
    clearTimeout(timer);
  }
  diagnosticTimers.clear();
}

// MODULE EXPORTS
module.exports = {
  activate,  // Called by VS Code when extension activates
  deactivate // Called by VS Code when extension deactivates (graceful cleanup)
};
