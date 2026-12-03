import type {
	IEditorOverrideServices,
	IWorkbenchConstructionOptions
} from "@codingame/monaco-vscode-api";
import getAccessibilityServiceOverride from "@codingame/monaco-vscode-accessibility-service-override";
import {
	getService,
	GroupOrientation,
	initialize as initializeMonacoService,
	INotificationService,
	IStorageService,
	LogLevel
} from "@codingame/monaco-vscode-api";
import { ICommandService, IExtensionService, ILogService, IViewsService } from "@codingame/monaco-vscode-api/services";
import { StorageScope, StorageTarget } from "@codingame/monaco-vscode-api/vscode/vs/platform/storage/common/storage";
import { URI } from "@codingame/monaco-vscode-api/vscode/vs/base/common/uri";
import { BrowserAuxiliaryWindowService } from "@codingame/monaco-vscode-api/vscode/vs/workbench/services/auxiliaryWindow/browser/auxiliaryWindowService";
import getAuthenticationServiceOverride from "@codingame/monaco-vscode-authentication-service-override";
import getConfigurationServiceOverride, { initUserConfiguration } from "@codingame/monaco-vscode-configuration-service-override";
import getDebugServiceOverride from "@codingame/monaco-vscode-debug-service-override";
import getDialogsServiceOverride from "@codingame/monaco-vscode-dialogs-service-override";
import getEnvironmentServiceOverride from "@codingame/monaco-vscode-environment-service-override";
import getExtensionGalleryServiceOverride from "@codingame/monaco-vscode-extension-gallery-service-override";
import getExtensionServiceOverride from "@codingame/monaco-vscode-extensions-service-override";
import { createIndexedDBProviders, RegisteredFileSystemProvider, RegisteredMemoryFile, RegisteredReadOnlyFile, registerFileSystemOverlay } from "@codingame/monaco-vscode-files-service-override";
import getKeybindingsServiceOverride, { initUserKeybindings } from "@codingame/monaco-vscode-keybindings-service-override";
import getLanguageDetectionWorkerServiceOverride from "@codingame/monaco-vscode-language-detection-worker-service-override";
import getLanguagesServiceOverride from "@codingame/monaco-vscode-languages-service-override";
import getLifecycleServiceOverride from "@codingame/monaco-vscode-lifecycle-service-override";
import getLogServiceOverride, { AbstractLogger, registerAdditionalLogger } from "@codingame/monaco-vscode-log-service-override";
import getMarkersServiceOverride from "@codingame/monaco-vscode-markers-service-override";
import getModelServiceOverride from "@codingame/monaco-vscode-model-service-override";
import getNotificationServiceOverride from "@codingame/monaco-vscode-notifications-service-override";
import getOutputServiceOverride from "@codingame/monaco-vscode-output-service-override";
import getPreferencesServiceOverride from "@codingame/monaco-vscode-preferences-service-override";
import getRemoteAgentServiceOverride from "@codingame/monaco-vscode-remote-agent-service-override";
import getScmServiceOverride from "@codingame/monaco-vscode-scm-service-override";
import getSearchServiceOverride from "@codingame/monaco-vscode-search-service-override";
import getSecretStorageServiceOverride from "@codingame/monaco-vscode-secret-storage-service-override";
import getSnippetServiceOverride from "@codingame/monaco-vscode-snippets-service-override";
import getStorageServiceOverride from "@codingame/monaco-vscode-storage-service-override";
import getTerminalServiceOverride from "@codingame/monaco-vscode-terminal-service-override";
import getTestingServiceOverride from "@codingame/monaco-vscode-testing-service-override";
import getTextmateServiceOverride from "@codingame/monaco-vscode-textmate-service-override";
import getThemeServiceOverride from "@codingame/monaco-vscode-theme-service-override";
import getBannerServiceOverride from "@codingame/monaco-vscode-view-banner-service-override";
import getStatusBarServiceOverride from "@codingame/monaco-vscode-view-status-bar-service-override";
import getTitleBarServiceOverride from "@codingame/monaco-vscode-view-title-bar-service-override";
import getWorkingCopyServiceOverride from "@codingame/monaco-vscode-working-copy-service-override";
import getWorkspaceTrustOverride from "@codingame/monaco-vscode-workspace-trust-service-override";
import * as monaco from "monaco-editor";
import * as vscode from "vscode";
// AI/chat disabled — re-enable when games configures it:
// import getChatServiceOverride, { ChatEntitlement } from '@codingame/monaco-vscode-chat-service-override'
// perf-trim: notebooks (.ipynb) — ~450KB gzip of its own worker + renderer infra, dropped from the initial bundle.
// import getNotebookServiceOverride from "@codingame/monaco-vscode-notebook-service-override";
import getUserDataProfileServiceOverride from "@codingame/monaco-vscode-user-data-profile-service-override";
// perf-trim: cloud settings-sync — never surfaced here, dropped from the initial bundle.
// import getUserDataSyncServiceOverride from "@codingame/monaco-vscode-user-data-sync-service-override";
// perf-trim: getting-started walkthroughs — dropped from the initial bundle.
// import getWalkThroughServiceOverride from "@codingame/monaco-vscode-walkthrough-service-override";
// perf-trim: welcome page — dropped from the initial bundle.
// import getWelcomeServiceOverride from "@codingame/monaco-vscode-welcome-service-override";
// AI/chat disabled:
// import getAiServiceOverride from '@codingame/monaco-vscode-ai-service-override'
import getCommentsServiceOverride from "@codingame/monaco-vscode-comments-service-override";
// perf-trim: cloud edit-sessions — dropped from the initial bundle.
// import getEditSessionsServiceOverride from "@codingame/monaco-vscode-edit-sessions-service-override";
import getEmmetServiceOverride from "@codingame/monaco-vscode-emmet-service-override";
import getExplorerServiceOverride from "@codingame/monaco-vscode-explorer-service-override";
// perf-trim: interactive window (REPL) — dropped from the initial bundle.
// import getInteractiveServiceOverride from "@codingame/monaco-vscode-interactive-service-override";
// perf-trim: issue reporter — dropped from the initial bundle.
// import getIssueServiceOverride from "@codingame/monaco-vscode-issue-service-override";
import getLocalizationServiceOverride from "@codingame/monaco-vscode-localization-service-override";
import getMultiDiffEditorServiceOverride from "@codingame/monaco-vscode-multi-diff-editor-service-override";
import getOutlineServiceOverride from "@codingame/monaco-vscode-outline-service-override";
import getPerformanceServiceOverride from "@codingame/monaco-vscode-performance-service-override";
import getRelauncherServiceOverride from "@codingame/monaco-vscode-relauncher-service-override";
// perf-trim: share provider — dropped from the initial bundle.
// import getShareServiceOverride from "@codingame/monaco-vscode-share-service-override";
// perf-trim: speech-to-text — dropped from the initial bundle.
// import getSpeechServiceOverride from "@codingame/monaco-vscode-speech-service-override";
// perf-trim: NPS surveys — dropped from the initial bundle.
// import getSurveyServiceOverride from "@codingame/monaco-vscode-survey-service-override";
import getTaskServiceOverride from "@codingame/monaco-vscode-task-service-override";
import getTelemetryServiceOverride from "@codingame/monaco-vscode-telemetry-service-override";
import getTimelineServiceOverride from "@codingame/monaco-vscode-timeline-service-override";
import getTreeSitterServiceOverride from "@codingame/monaco-vscode-treesitter-service-override";
import getUpdateServiceOverride from "@codingame/monaco-vscode-update-service-override";
import getMeteredConnectionServiceOverride from "@codingame/monaco-vscode-metered-connection-service-override";
// AI/chat disabled (MCP = Model Context Protocol, AI tooling):
// import getMcpServiceOverride from '@codingame/monaco-vscode-mcp-service-override'
import type { EnvironmentOverride } from "@codingame/monaco-vscode-api/workbench";
import { ExtensionHostKind, registerExtension } from "@codingame/monaco-vscode-api/extensions";
import { setUnexpectedErrorHandler } from "@codingame/monaco-vscode-api/monaco";
// perf-trim: A/B experiment assignment — dropped from the initial bundle.
// import getAssignmentServiceOverride from "@codingame/monaco-vscode-assignment-service-override";
// perf-trim: in-editor image resize — dropped from the initial bundle.
// import getImageResizeServiceOverride from "@codingame/monaco-vscode-image-resize-service-override";
// perf-trim: process explorer — dropped from the initial bundle.
// import getProcessControllerServiceOverride from "@codingame/monaco-vscode-process-explorer-service-override";
import getQuickAccessServiceOverride from "@codingame/monaco-vscode-quickaccess-service-override";
import { Worker } from "./demo/src/tools/fakeWorker";
import { TerminalBackend } from "./terminal-backend";
import { registerWorkspaceSearch } from "./workspace-search";
import "vscode/localExtensionHost";

// Default language / feature extensions (loaded for side effects)
import "@codingame/monaco-vscode-clojure-default-extension";
import "@codingame/monaco-vscode-coffeescript-default-extension";
import "@codingame/monaco-vscode-configuration-editing-default-extension";
import "@codingame/monaco-vscode-cpp-default-extension";
import "@codingame/monaco-vscode-csharp-default-extension";
import "@codingame/monaco-vscode-css-default-extension";
import "@codingame/monaco-vscode-css-language-features-default-extension";
import "@codingame/monaco-vscode-diff-default-extension";
import "@codingame/monaco-vscode-emmet-default-extension";
import "@codingame/monaco-vscode-fsharp-default-extension";
import "@codingame/monaco-vscode-go-default-extension";
import "@codingame/monaco-vscode-groovy-default-extension";
import "@codingame/monaco-vscode-html-default-extension";
import "@codingame/monaco-vscode-html-language-features-default-extension";
import "@codingame/monaco-vscode-ipynb-default-extension";
import "@codingame/monaco-vscode-java-default-extension";
import "@codingame/monaco-vscode-javascript-default-extension";
import "@codingame/monaco-vscode-json-default-extension";
import "@codingame/monaco-vscode-json-language-features-default-extension";
import "@codingame/monaco-vscode-julia-default-extension";
import "@codingame/monaco-vscode-lua-default-extension";
import "@codingame/monaco-vscode-markdown-basics-default-extension";
import "@codingame/monaco-vscode-markdown-language-features-default-extension";
import "@codingame/monaco-vscode-markdown-math-default-extension";
// (a merge's conflicts as VS Code shows them: Accept Current, Incoming or Both above each, packages/editor's git pull)
import "@codingame/monaco-vscode-merge-conflict-default-extension";
import "@codingame/monaco-vscode-npm-default-extension";
import "@codingame/monaco-vscode-objective-c-default-extension";
import "@codingame/monaco-vscode-perl-default-extension";
import "@codingame/monaco-vscode-php-default-extension";
import "@codingame/monaco-vscode-powershell-default-extension";
import "@codingame/monaco-vscode-python-default-extension";
import "@codingame/monaco-vscode-r-default-extension";
import "@codingame/monaco-vscode-references-view-default-extension";
import "@codingame/monaco-vscode-ruby-default-extension";
import "@codingame/monaco-vscode-rust-default-extension";
import "@codingame/monaco-vscode-scss-default-extension";
import "@codingame/monaco-vscode-search-result-default-extension";
import "@codingame/monaco-vscode-shellscript-default-extension";
import "@codingame/monaco-vscode-sql-default-extension";
import "@codingame/monaco-vscode-swift-default-extension";
import "@codingame/monaco-vscode-theme-defaults-default-extension";
import "@codingame/monaco-vscode-theme-seti-default-extension";
import "@codingame/monaco-vscode-typescript-basics-default-extension";
import "@codingame/monaco-vscode-typescript-language-features-default-extension";
import "@codingame/monaco-vscode-vb-default-extension";
import "@codingame/monaco-vscode-xml-default-extension";
import "@codingame/monaco-vscode-yaml-default-extension";

// The editor registers the default terminal's process factory (just-bash on the workspace fs). See terminal.ts.
export { setTerminalProcessFactory } from "./terminal-backend";

/** A notification showing: its severity, its message, where it's from, and its buttons. */
export interface ShownNotification { "severity": "info" | "warning" | "error"; "message": string; "source"?: string; "actions": string[] }

/** The notifications showing now — the toasts and the notification center's — as data: VS Code's extension API can't list
 *  them, so an agent (debug-mcp's `notifications`) would otherwise read them off the DOM. From the notification
 *  service's own model (its implementation's `model`: the interface has no list). */
export async function shownNotifications(): Promise<ShownNotification[]> {
	const service = await getService(INotificationService) as unknown as { "model"?: { "notifications": readonly { "severity": number; "message": { "raw"?: string; "original"?: unknown }; "source"?: string | { "label"?: string }; "actions"?: { "primary"?: readonly { "label": string }[]; "secondary"?: readonly { "label": string }[] } }[] } };
	const severities = ["info", "info", "warning", "error"] as const;

	return (service.model?.notifications ?? []).map((each) => ({
		"severity": severities[each.severity] ?? "info",
		"message": each.message.raw ?? String(each.message.original ?? ""),
		...each.source === undefined ? {} : { "source": typeof each.source === "string" ? each.source : each.source.label ?? "" },
		"actions": [...each.actions?.primary ?? [], ...each.actions?.secondary ?? []].map((action) => action.label)
	}));
}
export type { TerminalProcess, TerminalProcessFactory } from "./terminal-backend";

/** A file seeded into the workbench's in-memory workspace. */
export interface WorkbenchFile {
	/** Absolute in-workspace path, e.g. "/workspace/test.js". */
	"path": string;
	"contents": string;
	/** Register as read-only (default false). */
	"readonly"?: boolean;
}

/** The DOM containers the workbench parts attach into. The host (e.g. the games
 *  `<Workbench/>` component) owns this markup/layout and passes the elements in. */
export interface WorkbenchParts {
	"sidebar": HTMLElement;
	"editors": HTMLElement;
	"panel": HTMLElement;
	"statusbar": HTMLElement;
	"auxbar": HTMLElement;
}

export interface BootOptions {
	/** Who lays out the workbench. "views" (default): the consumer does, and each part attaches into its container in
	 *  `parts`. "workbench": VS Code does — its whole layout (activity bar, sidebar, editors, panel, auxiliary bar, status
	 *  bar, with its own sashes, movable views and a remembered layout) renders into `container`; `parts` is unused. */
	"layout"?: "views" | "workbench";
	/** Containers the workbench parts attach into (assembled by the consumer). Required for the "views" layout. */
	"parts"?: WorkbenchParts;
	/** Default values for VS Code settings (e.g. hiding the menu bar), under the user's own settings. */
	"configurationDefaults"?: Record<string, unknown>;
	/** The status bar's window indicator (bottom left). Default: the product name, with no command. Keep `command` a
	 *  string: VS Code falls back to its "remote window" menu only when it's missing, so "" leaves the item inert. */
	"windowIndicator"?: { "label": string; "tooltip"?: string; "command"?: string };
	/** "workbench" layout: view containers to keep off the activity bar (e.g. "workbench.view.scm"), as if each were
	 *  hidden from its context menu. Reapplied on every boot. */
	"hiddenViewContainers"?: string[];
	/** Where the workbench itself mounts. Default: document.body. */
	"container"?: HTMLElement;
	/** Auto-trust the workspace, suppressing the trust prompt. Default: true. */
	"trusted"?: boolean;
	/** Files seeded into the in-memory workspace. Default: none. */
	"files"?: WorkbenchFile[];
	/** Files (by path) opened on first layout, one editor column each. Default: none. */
	"openEditors"?: string[];
	/** VS Code user settings (the settings.json object). Default: {}. */
	"configuration"?: Record<string, unknown>;
	/** Keybinding entries (the keybindings.json array). Default: []. */
	"keybindings"?: unknown[];
	/** Workspace folder root. Default: "/workspace". */
	"workspaceFolder"?: string;
	/** Product name shown in the title bar / window indicator. Default: "monaco-vscode-api". */
	"productName"?: string;
	/** Called when a document is saved, with its path and new contents — lets the consumer
	 *  forward edits elsewhere (e.g. into an almostnode box's VirtualFS for a live preview). */
	"onSave"?: (path: string, contents: string) => void;
	/** Where VS Code's new windows open (Move Editor into New Window, an editor dragged out of the workbench): a
	 *  same-origin Window the consumer provides, e.g. a blank iframe in a dock panel of the page around this one. VS
	 *  Code moves the editor group's live DOM into it, as it would into a popup. Resolve undefined for a real popup.
	 *  VS Code closes the window by calling its `close()`, so a consumer's window closes its frame from there; the
	 *  consumer tells VS Code the user closed it with an `unload` event on the window. */
	"openAuxiliaryWindow"?: (request: AuxiliaryWindowRequest) => Promise<Window | undefined>;
}

/** What VS Code asks of a new window: where it wants it, in screen coordinates (an editor dropped outside the
 *  workbench asks for the drop point). */
export interface AuxiliaryWindowRequest {
	"bounds"?: { "x"?: number; "y"?: number; "width"?: number; "height"?: number };
}

// VS Code opens every auxiliary window through this one private method (a `window.open("about:blank")`); the rest of
// the service — moving the editor part's DOM in, copying styles, focus and close tracking — only needs a same-origin
// Window back. So asking the consumer first, with the popup as the fallback, is the whole override.
const auxiliaryWindowService = BrowserAuxiliaryWindowService.prototype as unknown as { "openWindow": (options?: AuxiliaryWindowRequest) => Promise<Window | undefined> };
const openPopupWindow = auxiliaryWindowService.openWindow;
let openHostedWindow: BootOptions["openAuxiliaryWindow"];

auxiliaryWindowService.openWindow = async function(this: unknown, options) {
	return (await openHostedWindow?.({ "bounds": options?.bounds })) ?? openPopupWindow.call(this, options);
};

// Workers — static; referenced by MonacoEnvironment below.
const workers: Partial<Record<string, Worker>> = {
	"editorWorkerService": new Worker(
		new URL("monaco-editor/esm/vs/editor/editor.worker.js", import.meta.url),
		{ "type": "module" }
	),
	"extensionHostWorkerMain": new Worker(
		new URL("@codingame/monaco-vscode-api/workers/extensionHost.worker", import.meta.url),
		{ "type": "module" }
	),
	"TextMateWorker": new Worker(
		new URL("@codingame/monaco-vscode-textmate-service-override/worker", import.meta.url),
		{ "type": "module" }
	),
	"OutputLinkDetectionWorker": new Worker(
		new URL("@codingame/monaco-vscode-output-service-override/worker", import.meta.url),
		{ "type": "module" }
	),
	"LanguageDetectionWorker": new Worker(
		new URL(
			"@codingame/monaco-vscode-language-detection-worker-service-override/worker",
			import.meta.url
		),
		{ "type": "module" }
	),
	// perf-trim: notebooks disabled (see getNotebookServiceOverride below) — referencing the worker URL
	// would still make vite emit the unused ~270KB notebook worker.
	// "NotebookEditorWorker": new Worker(
	//   new URL("@codingame/monaco-vscode-notebook-service-override/worker", import.meta.url),
	//   { "type": "module" }
	// ),
	"LocalFileSearchWorker": new Worker(
		new URL("@codingame/monaco-vscode-search-service-override/worker", import.meta.url),
		{ "type": "module" }
	)
};

window.MonacoEnvironment = {
	"getWorkerUrl": function(_, label) {
		return workers[label]?.url.toString();
	},
	"getWorkerOptions": function(_, label) {
		return workers[label]?.options;
	}
};

const envOptions: EnvironmentOverride = {
	// Otherwise, VSCode detect it as the first open workspace folder
	// which make the search result extension fail as it's not able to know what was detected by VSCode
	"userHome": URI.file("/")
};

const commonServices: IEditorOverrideServices = {
	...getAuthenticationServiceOverride(),
	...getLogServiceOverride(),
	...getExtensionServiceOverride({
		"enableWorkerExtensionHost": true
	}),
	...getExtensionGalleryServiceOverride({ "webOnly": false }),
	...getModelServiceOverride(),
	...getNotificationServiceOverride(),
	...getDialogsServiceOverride(),
	...getConfigurationServiceOverride(),
	...getKeybindingsServiceOverride(),
	...getTextmateServiceOverride(),
	...getTreeSitterServiceOverride(),
	...getThemeServiceOverride(),
	...getLanguagesServiceOverride(),
	...getDebugServiceOverride(),
	...getPreferencesServiceOverride(),
	...getOutlineServiceOverride(),
	...getTimelineServiceOverride(),
	...getBannerServiceOverride(),
	...getStatusBarServiceOverride(),
	...getTitleBarServiceOverride(),
	...getSnippetServiceOverride(),
	...getOutputServiceOverride(),
	...getTerminalServiceOverride(new TerminalBackend()),
	...getSearchServiceOverride(),
	...getMarkersServiceOverride(),
	...getAccessibilityServiceOverride(),
	...getLanguageDetectionWorkerServiceOverride(),
	...getStorageServiceOverride({
		"fallbackOverride": {
			"workbench.activity.showAccounts": false
			// AI/chat disabled — `chat.setupContext` seeding removed (was pre-enabling Copilot).
		}
	}),
	...getRemoteAgentServiceOverride({ "scanRemoteExtensions": true }),
	...getLifecycleServiceOverride(),
	...getEnvironmentServiceOverride(),
	...getWorkspaceTrustOverride(),
	...getWorkingCopyServiceOverride(),
	...getScmServiceOverride(),
	...getTestingServiceOverride(),
	// AI/chat disabled — re-enable when games configures it:
	// ...getChatServiceOverride({
	//   defaultAccount: {
	//     entitlementsData: {
	//       access_type_sku: 'unused',
	//       assigned_date: 'unused',
	//       can_signup_for_limited: false,
	//       copilot_plan: 'enterprise',
	//       organization_login_list: [],
	//       analytics_tracking_id: 'unused',
	//       chat_enabled: true
	//     },
	//     accountName: 'unused',
	//     authenticationProvider: { id: 'unused', name: 'unused', enterprise: true },
	//     enterprise: true,
	//     sessionId: 'unused'
	//   }
	// }),
	// perf-trim: notebooks removed from the initial bundle (see import above).
	// ...getNotebookServiceOverride(),
	// perf-trim: welcome / walkthrough / cloud settings-sync removed from the initial bundle.
	// ...getWelcomeServiceOverride(),
	// ...getWalkThroughServiceOverride(),
	...getUserDataProfileServiceOverride(),
	// ...getUserDataSyncServiceOverride(),
	// AI/chat disabled:
	// ...getAiServiceOverride(),
	...getTaskServiceOverride(),
	...getCommentsServiceOverride(),
	// perf-trim: cloud edit-sessions removed from the initial bundle.
	// ...getEditSessionsServiceOverride(),
	...getEmmetServiceOverride(),
	// perf-trim: interactive window (REPL) / issue reporter removed from the initial bundle.
	// ...getInteractiveServiceOverride(),
	// ...getIssueServiceOverride(),
	...getMultiDiffEditorServiceOverride(),
	...getPerformanceServiceOverride(),
	...getRelauncherServiceOverride(),
	// perf-trim: share provider / speech-to-text / NPS surveys removed from the initial bundle.
	// ...getShareServiceOverride(),
	// ...getSpeechServiceOverride(),
	// ...getSurveyServiceOverride(),
	...getUpdateServiceOverride(),
	// Metered connections (data saver): extension update checks pause on them. Bundled in the base override until
	// 37.3.0 split it out; without it the stub reports every connection as unmetered.
	...getMeteredConnectionServiceOverride(),
	...getExplorerServiceOverride(),
	...getLocalizationServiceOverride({
		"clearLocale": async function() {
			const url = new URL(window.location.href);

			url.searchParams.delete("locale");
			window.history.pushState(null, "", url.toString());
		},
		"setLocale": async function(id) {
			const url = new URL(window.location.href);

			url.searchParams.set("locale", id);
			window.history.pushState(null, "", url.toString());
		},
		"availableLanguages": [
			{ "locale": "en", "languageName": "English" }
		]
	}),
	...getSecretStorageServiceOverride(),
	...getTelemetryServiceOverride()
	// AI/chat disabled (MCP = Model Context Protocol):
	// ...getMcpServiceOverride(),
	// perf-trim: process explorer / in-editor image resize / A/B assignment removed from the initial bundle.
	// ...getProcessControllerServiceOverride(),
	// ...getImageResizeServiceOverride(),
	// ...getAssignmentServiceOverride()
};

/**
 * Boot the VS Code workbench into consumer-provided containers.
 *
 * The consumer owns the host markup/layout (the part containers + their arrangement) and the
 * workspace contents (`files`/`openEditors`), so this component carries no demo specifics — it
 * wires services, seeds the in-memory workspace, mounts the workbench, and attaches each part
 * into `options.parts`. Workspace trust is auto-granted by default (`trusted`).
 */
export async function boot(options: BootOptions): Promise<void> {
	const {
		layout = "views",
		parts,
		configurationDefaults = {},
		hiddenViewContainers = [],
		windowIndicator,
		container = document.body,
		trusted = true,
		files = [],
		openEditors = [],
		configuration = {},
		keybindings = [],
		workspaceFolder = "/workspace",
		productName = "monaco-vscode-api",
		onSave
	} = options;

	openHostedWindow = options.openAuxiliaryWindow;

	await createIndexedDBProviders();

	const fileSystemProvider = new RegisteredFileSystemProvider(false);

	for (const file of files) {
		const uri = URI.file(file.path);

		if (file.readonly) {
			const content = new TextEncoder().encode(file.contents);

			fileSystemProvider.registerFile(new RegisteredReadOnlyFile(uri, async () => content, content.length));
		} else {
			fileSystemProvider.registerFile(new RegisteredMemoryFile(uri, file.contents));
		}
	}

	// eslint-disable-next-line ts/no-unsafe-enum-assignment -- the files override's provider declares the platform's file enums from its own copy of them: the same values, a distinct type
	registerFileSystemOverlay(1, fileSystemProvider);

	// Set configuration before initializing the service so it's directly available (especially
	// the theme, to prevent a flicker).
	await Promise.all([
		initUserConfiguration(JSON.stringify(configuration)),
		initUserKeybindings(JSON.stringify(keybindings))
	]);

	const constructOptions: IWorkbenchConstructionOptions = {
		// trusted → disable the workspace-trust feature entirely (no prompt).
		"enableWorkspaceTrust": !trusted,
		"windowIndicator": { "label": productName, "tooltip": "", "command": "", ...windowIndicator },
		"workspaceProvider": {
			"trusted": trusted,
			"open": async function() {
				window.open(window.location.href);

				return true;
			},
			"workspace": {
				// Single-folder workspace → the explorer shows just this folder by its basename
				// (e.g. "war2") with its contents at the root, rather than a multi-root wrapper.
				"folderUri": URI.file(workspaceFolder)
			}
		},
		"developmentOptions": {
			"logLevel": LogLevel.Info
		},
		"configurationDefaults": {
			// eslint-disable-next-line no-template-curly-in-string -- VS Code title-bar template syntax, not a JS interpolation
			"window.title": productName + "${separator}${dirty}${activeEditorShort}",
			// The web default ("keyboardOnly") asks "Leave site?" on a keyboard reload/close (Cmd+R, Cmd+W). Nothing is
			// lost by leaving — unsaved editors are backed up and the workspace persists — so don't ask. Set here, not in
			// an extension's configurationDefaults: those can't override an application-scoped setting.
			"window.confirmBeforeClose": "never",
			...configurationDefaults
		},
		"defaultLayout": {
			"editors": openEditors.map((path, index) => ({
				"uri": monaco.Uri.file(path),
				"viewColumn": index + 1
			})),
			"layout": openEditors.length > 0
				? { "editors": { "orientation": GroupOrientation.HORIZONTAL, "groups": openEditors.map(() => ({ "size": 1 })) } }
				: undefined,
			"force": true
		},
		"productConfiguration": {
			"nameShort": productName,
			"nameLong": productName,
			"extensionsGallery": {
				"serviceUrl": "https://open-vsx.org/vscode/gallery",
				"resourceUrlTemplate": "https://open-vsx.org/vscode/unpkg/{publisher}/{name}/{version}/{path}",
				"extensionUrlTemplate": "https://open-vsx.org/vscode/gallery/{publisher}/{name}/latest", // https://github.com/eclipse/openvsx/issues/1036#issuecomment-2476449435
				"controlUrl": "",
				"nlsBaseUrl": ""
			}
		}
	};

	if (layout === "views" && parts === undefined) {
		throw new Error("boot: the \"views\" layout needs `parts`");
	}

	// The two layouts are alternative service sets, and each is loaded only when chosen: a layout's module has import
	// side effects (the views one builds its own hidden set of parts), so loading the views one under the full workbench
	// creates a second editor part and the workbench's fails to restore ("group (1) has already a widget").
	const views = layout === "views" ? await import("@codingame/monaco-vscode-views-service-override") : undefined;
	const layoutServices = views === undefined
		? (await import("@codingame/monaco-vscode-workbench-service-override")).default(undefined, undefined)
		: views.default((await import("./demo/src/features/editor")).openNewCodeEditor, undefined);

	await initializeMonacoService(
		{
			...commonServices,
			...layoutServices,
			...getQuickAccessServiceOverride(views === undefined
				? { "isKeybindingConfigurationVisible": () => true, "shouldUseGlobalPicker": () => true }
				: {
					"isKeybindingConfigurationVisible": views.isEditorPartVisible,
					"shouldUseGlobalPicker": (_editor, isStandalone) => !isStandalone && views.isEditorPartVisible()
				})
		},
		container,
		constructOptions,
		envOptions
	);

	if (layout === "workbench" && hiddenViewContainers.length > 0) {
		await hideViewContainers(hiddenViewContainers);
	}

	// file: searches (findFiles, the search view) honour their include and exclude globs (workspace-search.ts).
	await registerWorkspaceSearch();


	setUnexpectedErrorHandler((error) => {
		console.info("Unexpected error", error instanceof Error ? (error.stack ?? error.message) : error);
	});

	const attached = views !== undefined && parts !== undefined
		? [
			{ "part": views.Parts.SIDEBAR_PART, "element": parts.sidebar, "onDidElementChange": views.onDidChangeSideBarPosition },
			{ "part": views.Parts.PANEL_PART, "element": parts.panel, "onDidElementChange": undefined },
			{ "part": views.Parts.EDITOR_PART, "element": parts.editors, "onDidElementChange": undefined },
			{ "part": views.Parts.STATUSBAR_PART, "element": parts.statusbar, "onDidElementChange": undefined },
			{ "part": views.Parts.AUXILIARYBAR_PART, "element": parts.auxbar, "onDidElementChange": views.onDidChangeSideBarPosition }
		]
		: [];

	for (const config of attached) {
		views!.attachPart(config.part, config.element);

		config.onDidElementChange?.(() => {
			views!.attachPart(config.part, config.element);
		});

		if (!views!.isPartVisibile(config.part)) {
			// eslint-disable-next-line webawesome/no-inline-styles -- toggling a workbench part's visibility (show/hide); intrinsic layout state, not themeable chrome
			config.element.style.display = "none";
		}

		views!.onPartVisibilityChange(config.part, (visible) => {
			// eslint-disable-next-line webawesome/no-inline-styles -- toggling a workbench part's visibility (show/hide); intrinsic layout state, not themeable chrome
			config.element.style.display = visible ? "block" : "none";
		});
	}

	if (onSave !== undefined && onSave !== null) {
		vscode.workspace.onDidSaveTextDocument((document) => {
			onSave(document.uri.path, document.getText());
		});
	}
}

/**
 * Keep view containers off the activity bar the way VS Code itself does when you hide one from its context menu: unpin
 * and hide it in the stored activity-bar state. The activity bar follows that key live, so this applies right away (and
 * from the first frame on later loads, since it's stored).
 */
async function hideViewContainers(ids: string[]): Promise<void> {
	const key = "workbench.activity.pinnedViewlets2";
	const storage = await getService(IStorageService);
	const entries = JSON.parse(storage.get(key, StorageScope.PROFILE, "[]")) as { "id": string; "pinned": boolean; "visible"?: boolean; "order"?: number }[];

	for (const id of ids) {
		const entry = entries.find((candidate) => candidate.id === id);

		if (entry === undefined) {
			entries.push({ "id": id, "pinned": false, "visible": false });
		} else {
			entry.pinned = false;
			entry.visible = false;
		}
	}

	storage.store(key, JSON.stringify(entries), StorageScope.PROFILE, StorageTarget.USER);
}

/** A trace window going (`traceLog`): what it keeps and where it goes, and when it closes; one at a time. */
let tracing: { "matches": (message: string) => boolean; "forward": (level: string, message: string) => void; "until": number } | undefined;

/** A value in a log message, as text. */
function shown(value: unknown): string {
	if (typeof value === "string") {
		return value;
	}

	try {
		return value instanceof Error ? value.message : JSON.stringify(value) ?? String(value);
	} catch {
		return String(value);
	}
}

/**
 * One more logger in the window log (the log service override's own hook, registered before the services start): it
 * hands on what a trace window keeps, whatever its level, and is silent otherwise. (The log service itself is a delayed
 * instance behind a proxy, so wrapping it reaches nothing the components call.)
 */
class TraceSink extends AbstractLogger {
	public trace(message: string, ...args: unknown[]): void {
		this.say("trace", message, args);
	}

	public debug(message: string, ...args: unknown[]): void {
		this.say("debug", message, args);
	}

	public info(message: string, ...args: unknown[]): void {
		this.say("info", message, args);
	}

	public warn(message: string, ...args: unknown[]): void {
		this.say("warn", message, args);
	}

	public error(message: string | Error, ...args: unknown[]): void {
		this.say("error", message, args);
	}

	public flush(): void { /* nothing kept */ }

	private say(level: string, message: unknown, args: unknown[]): void {
		const window = tracing;

		if (window !== undefined) {
			const text = [message, ...args].map(shown).join(" ");

			if (window.matches(text)) {
				window.forward(level, text);
			}
		}
	}
}

registerAdditionalLogger(new TraceSink());

/**
 * VS Code's log at trace for `ms`, each message `matches` keeps handed to `forward` (its level and its text): what a
 * component says only at trace — `[text file model] doSave(3) - exit - …` — that the default level leaves out. The
 * level is set back after. One window at a time: another while one is going says until when. Resolves when it closes.
 */
export async function traceLog(matches: (message: string) => boolean, forward: (level: string, message: string) => void, ms: number): Promise<void> {
	if (tracing !== undefined) {
		throw new Error(`a trace is going until ${new Date(tracing.until).toISOString()}`);
	}

	const log = await getService(ILogService);
	const before = log.getLevel();

	tracing = { "matches": matches, "forward": forward, "until": Date.now() + ms };
	log.setLevel(LogLevel.Trace);

	try {
		await new Promise((resolve) => {
			setTimeout(resolve, ms);
		});
	} finally {
		log.setLevel(before);
		tracing = undefined;
	}
}

export async function extensionContributions(key: string): Promise<{ "extension": string; "value": unknown }[]> {
	const extensions = await getService(IExtensionService);

	await extensions.whenInstalledExtensionsRegistered();

	return extensions.extensions.flatMap((extension) => {
		const value = (extension.contributes as Record<string, unknown> | undefined)?.[key];

		return value === undefined ? [] : [{ "extension": extension.identifier.value, "value": value }];
	});
}

/** The commands that typing, moving the cursor and the suggest widget run many times a second, the internal ones, and
 *  the editor's own request/answer reads (the hub and the shell poll them: annotations, metrics, the architecture, git
 *  status, a pane's refresh): left out of onWorkbenchActivity and onCommandRun. */
const NOISY = /^(?:_|editor\.(?:annotations|metrics|arch|history)\.|editor\.git\.(?:status|file)$|editor\.pane\.refresh$|type$|default:type$|compositionType$|compositionStart$|compositionEnd$|replacePreviousChar$|setContext$|cursor|delete|tab$|outdent$|scroll|undo$|redo$|editor\.action\.(?:trigger|inlineSuggest|wordHighlight|hideSuggestWidget|selectNextSuggestion|selectPrevSuggestion|clipboard)|acceptSelectedSuggestion|hideSuggestWidget|selectNextSuggestion|selectPrevSuggestion|editor\.action\.internal|notifications\.)/u;

/**
 * What the person does in the workbench, for the editor's session timeline (packages/api/README.md O6): each command
 * run, by its id (the NOISY ones left out), and each view or panel shown, by its id. Never what was typed, or a file.
 */
export async function onWorkbenchActivity(listener: (event: { "name": "command.run" | "pane.opened"; "detail": string }) => void): Promise<{ "dispose": () => void }> {
	const commands = (await getService(ICommandService)).onDidExecuteCommand((event) => {
		if (!NOISY.test(event.commandId)) {
			listener({ "name": "command.run", "detail": event.commandId });
		}
	});
	const views = (await getService(IViewsService)).onDidChangeViewVisibility((event) => {
		if (event.visible) {
			listener({ "name": "pane.opened", "detail": event.id });
		}
	});

	return {
		"dispose": () => {
			commands.dispose();
			views.dispose();
		}
	};
}

export async function onCommandRun(listener: (id: string) => () => void): Promise<{ "dispose": () => void }> {
	const commands = await getService(ICommandService);
	const original = commands.executeCommand;

	// WORKAROUND: VS Code's onDidExecuteCommand fires once a command's handler is called, not once what it returns has
	// settled, so a command's finish is found by wrapping the call. The service is made when first used, behind a proxy
	// that keeps each method it hands out: the kept one goes, so the next call reads the wrapper.
	delete (commands as Partial<typeof commands>).executeCommand;
	commands.executeCommand = async function<R>(id: string, ...args: unknown[]): Promise<R | undefined> {
		const finished = NOISY.test(id) ? undefined : listener(id);

		try {
			return await original.call(commands, id, ...args) as R | undefined;
		} finally {
			finished?.();
		}
	};

	return {
		"dispose": () => {
			commands.executeCommand = original;
		}
	};
}

/** Call `listener` as extensions are registered and go (one loaded from outside, later than the built-in ones). */
export async function onExtensionsChanged(listener: () => void): Promise<{ "dispose": () => void }> {
	return (await getService(IExtensionService)).onDidChangeExtensions(listener);
}

// Re-exported so the consumer (games) can register its own extension(s) and set the default API:
//   registerExtension({ name, publisher, version, engines }, ExtensionHostKind.LocalProcess).setAsDefaultApi()
export { ExtensionHostKind, registerExtension, registerFileSystemOverlay };

// Filesystem primitives re-exported so consumers can build + register custom overlay providers
// (e.g. games' CDN-backed node_modules resolver) without depending on @codingame packages directly.
export {
	FileChangeType,
	FilePermission,
	FileSystemProviderCapabilities,
	FileSystemProviderError,
	FileSystemProviderErrorCode,
	FileType
} from "@codingame/monaco-vscode-files-service-override";

// The workbench's URI class — the file service's own (monaco's `Uri` is the same class, declared apart) — for providers
// that announce changes to paths they weren't handed a URI for.
export { URI as Uri } from "@codingame/monaco-vscode-api/vscode/vs/base/common/uri";

export type {
	IFileChange,
	IFileSystemProviderWithFileReadWriteCapability,
	IStat
} from "@codingame/monaco-vscode-files-service-override";
// Custom views re-exported so a consumer can render arbitrary DOM into a view (renderBody) placed in the
// sidebar / panel / auxiliary bar (ViewContainerLocation) — real DOM, not a sandboxed webview iframe, so it
// composites everywhere. (silo's review burndown; mirrors the @codingame demo's customView feature.)
// From the modules both layouts share (each layout's override re-exports these), so importing them loads neither.
// The pane beside an editor: what extensions' pane views draw in, level with the code (pane.ts; the workbench's pane-views.ts).
export type { PaneEntry, PaneMark, PaneRender, PaneRunBall, PaneView } from "./pane";
export { renderMarkdown, rollPaneBall, showPane, showPaneRuns, showPaneViews } from "./pane";
export { registerCustomView, viewContainerRegistry } from "@codingame/monaco-vscode-api/service-override/tools/views";
export { ViewContainerLocation } from "@codingame/monaco-vscode-api/vscode/vs/workbench/common/views";

// The architecture reports: probes for the channels monaco-vscode-api opens (workers, extension host RPC, webviews) —
// they patch VSCode internals, so they must come from THIS bundle.
export type { ArchNodeSpec, ArchSink, NodeState, TrafficKind } from "./architecture/protocol";
export type { MonacoProbeOptions, WorkerIdentity } from "./architecture/probes";
export { installMonacoProbes, monacoWorkerId, extensionHostId, EXT_HOST_IFRAME, WEBVIEW_SERVICE_WORKER } from "./architecture/probes";
