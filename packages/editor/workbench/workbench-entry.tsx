/** @jsxImportSource preact */
import type { WorkbenchFile } from "@brianjenkins94/monaco-vscode-api/main";
import type { StepSaid } from "../shared/startup";
import type { Given } from "../type-server";
import type { LocalKind, Registered } from "./extensions";
import { failureText } from "@brianjenkins94/editor-api/failures";
import { classifyUrl, identifyWorker } from "@brianjenkins94/editor-api/probes";
import { createHub, createRpcClient } from "@brianjenkins94/hub";
import { boot, ExtensionHostKind, installMonacoProbes, onWorkbenchActivity, registerExtension, registerFileSystemOverlay, setTerminalProcessFactory } from "@brianjenkins94/monaco-vscode-api/main";
import { isCancellation, observe } from "@brianjenkins94/observability";
import bridgeExtension from "bridge:extension";
import capabilitiesExtension from "capabilities:extension";
import settingsDefaults from "editor:settings-defaults";
import historyExtension from "history:extension";
import insightsExtension from "insights:extension";
import marginExtension from "margin:extension";
import { render } from "preact";
import { bablrExtension, installBablr } from "../bablr";
import { debuggerExtension, installDebugger } from "../debugger";
import { eslintExtension, installEslint } from "../eslint";
import { nodeModulesProvider } from "../npm/node-modules-provider";
import { packagesChannel, storeBuffers } from "../npm/stores";
import { beforeTypes, watchVersions } from "../npm/versions";
import { installRunFile, runFileExtension } from "../run";
import { installLiveRuns } from "../run/live";
import { NETWORK_PROBES } from "../shared/architecture";
import { nameEditorsWorkers } from "../shared/coverage";
import { reportWorkbenchMetrics } from "../shared/editor-metrics";
import { BABLR, borrow, ESLINT, isPagesOwn, lend } from "../shared/lent";
import { windowClientTransport } from "../shared/pane-link";
import { STARTUP } from "../shared/startup";
import { codeToolsExtension, installCodeTools } from "./agent-tools/code-tools";
import { installEditorState } from "./agent-tools/editor-state";
import { fsTraceExtension, installFsTrace } from "./agent-tools/fs-trace";
import { installRepositoryTools } from "./agent-tools/repository-tools";
import { installVscodeTrace, vscodeTraceExtension } from "./agent-tools/vscode-trace";
import { installWorkspaceTools } from "./agent-tools/workspace-tools";
import { architectureCheckExtension, installArchitectureCheck } from "./architecture/architecture-check";
import { architectureStore } from "./architecture/architecture-store";
import { backlogExtension, backlogReader, installBacklog } from "./backlog";
import { wireWorkbenchHub } from "./bridge-link";
import { installCapabilityConfirm } from "./capability-confirm";
import { installCodeReach } from "./code-reach";
import { decisionsExtension, installDecisions } from "./decisions";
import { loadContributedExtensions, ownApi, registerExtensionFolder } from "./extensions";
import { fileLinksExtension, followLink, installFileLinks } from "./file-links";
import { gitHistoryExtension, installGitHistory } from "./git/git-history";
import { installGitPush } from "./git/git-push";
import { commitPart, installGitReview } from "./git/git-review";
import { installGitService } from "./git/git-service";
import { installPaneViews } from "./pane-views";
import { installPreviewGate } from "./previews/preview-gate";
import { installPreviewOpen, previewOpenExtension } from "./previews/preview-open";
import { installPreviewReports } from "./previews/preview-reports";
import { installPreviewSessions, previewSessionExtension } from "./previews/preview-session";
import { installDoing } from "./programs/doing";
import { createNodeRunner } from "./programs/node-runner";
import { announceWorkspaceSettings, followProjectSwitches, openProject, serveOrigin } from "./project";
import { NONE, saidBack } from "./project/unpushed";
import { finishRunsSoon } from "./runs";
import { installSaves } from "./saves";
import { installRemovals, removalsExtension } from "./saves/removals";
import { installStylesNeeded, stylesNeededExtension } from "./styles-needed";
import { installTasks, tasksExtension } from "./tasks";
import { createBashProcess, serveTerminals } from "./terminal";
import { installTestsNeeded } from "./tests-needed";
import { installTestNotice, testNoticeExtension } from "./tests-needed/test-notice";
import { followSystemTheme, showVsCodeTheme } from "./theme-follow";
import { installWaysInUsed } from "./ways-in";
import { Workbench } from "./Workbench";
import { configuration, keybindings } from "./workspace";
import { holdFiles, installWorkspaceFs } from "./workspace-fs";
import { installOuterFiles, lendFiles, onOuterFiles, outerFiles, outerFilesExtension } from "./workspace-fs/outer";
import { OVERRIDABLE_DEFAULTS } from "./workspace-fs/default-files";
import "../shared/instance";
import "../shared/hidden-timers";
import "theme/documents";

performance.mark("editor/entry");
// (before the architecture's probe, which knows a worker by the name it's started with)
nameEditorsWorkers();

interface Init { "files": WorkbenchFile[]; "workspaceFolder"?: string }

const host = window.opener ?? window.parent;
const paneId = new URLSearchParams(location.search).get("pane") ?? "editor";

window.addEventListener("scroll", () => {
	if (document.body.scrollLeft !== 0 || document.body.scrollTop !== 0) {
		document.body.scrollLeft = 0;
		document.body.scrollTop = 0;
	}

	if (document.documentElement.scrollLeft !== 0 || document.documentElement.scrollTop !== 0) {
		document.documentElement.scrollLeft = 0;
		document.documentElement.scrollTop = 0;
	}
}, true);

const workbenchHub = createHub({ "id": "workbench" });

workbenchHub.link(windowClientTransport(paneId, host));

const { "log": paneLog, architecture } = observe(workbenchHub, { "network": NETWORK_PROBES });
const architectureSeen = architectureStore(workbenchHub);

// (what no hub carries, D-43: the workers the workbench starts, each extension host's calls and the workers it starts,
// and webviews; they patch VS Code's own classes, so they go in before boot makes any)
const { "promise": workspaceMounted, "resolve": mountedWorkspace } = Promise.withResolvers<{ "root": string; "buffer"?: SharedArrayBuffer }>();

installMonacoProbes(architecture, {
	"identifyWorker": identifyWorker,
	"classifyUrl": classifyUrl,
	"typeServerFiles": async function() {
		const { root, buffer } = await workspaceMounted;

		await beforeTypes();

		return buffer && {
			"url": new URL("./type-server.js", location.href).href,
			"data": {
				"root": root,
				"buffer": buffer,
				"channel": packagesChannel()
			} satisfies Given
		};
	}
});

window.addEventListener("error", (event) => {
	if (!event.message.includes("ResizeObserver loop")) {
		paneLog.error("uncaught error", {
			"message": event.message,
			"file": event.filename,
			"line": event.lineno,
			"stack": stackOf(event.error)
		});
	}
});
window.addEventListener("unhandledrejection", (event) => {
	const { reason } = event;

	if (isCancellation(reason)) {
		event.preventDefault();

		return;
	}

	paneLog.error("unhandled rejection", {
		"reason": reasonText(reason),
		"stack": stackOf(reason instanceof ErrorEvent
			? reason.error
			: reason)
	});
});

function stackOf(thrown: unknown): string | undefined {
	const stack = (thrown as { "stack"?: unknown } | null | undefined)?.stack;

	return typeof stack === "string"
		? stack
		: undefined;
}

function reasonText(reason: unknown): string {
	if (reason instanceof ErrorEvent) {
		return `${reason.message || "a worker failed"}${reason.filename === ""
			? ""
			: ` (${reason.filename}:${reason.lineno})`}`;
	}

	return reason instanceof Error
		? reason.message
		: failureText(reason);
}

function builtIn<Kind extends LocalKind>(extension: { "base": string; "manifest": Parameters<typeof registerExtensionFolder>[0] }, kind: Kind): Registered<Kind> {
	return registerExtensionFolder(extension.manifest, new URL(extension.base, location.href), kind);
}

function errText(error: unknown): string {
	if (error instanceof Error) {
		return error.message;
	}

	if (typeof error === "string") {
		return error;
	}

	try {
		return JSON.stringify(error);
	} catch {
		return "unknown error";
	}
}

// How a step of the editor's starting goes, for the shell's line (F-228).
function startupSays(step: StepSaid["step"], state: StepSaid["state"]): void {
	workbenchHub.publish(STARTUP, { "step": step, "state": state } satisfies StepSaid);
}

let workbenchContainer: HTMLElement | undefined;
let init: Init | undefined;
let booted = false;
let apiReady: (api: typeof import("vscode")) => void;
const vscodeApi = new Promise<typeof import("vscode")>((resolve) => {
	apiReady = resolve;
});

function bootWithFallbackViewport(root: HTMLElement): void {
	if (root.clientWidth > 0 && root.clientHeight > 0) {
		return;
	}

	/* eslint-disable webawesome/no-inline-styles -- fallback viewport dims for an unlaid-out host (0×0), so the workbench can measure at boot; restored below. Intrinsic geometry, not themeable chrome. */
	root.style.width = "1280px";
	root.style.height = "720px";
	/* eslint-enable webawesome/no-inline-styles */

	const restore = (): void => {
		if (window.innerWidth === 0 || window.innerHeight === 0) {
			return;
		}

		root.style.removeProperty("width");
		root.style.removeProperty("height");
		window.removeEventListener("resize", restore);
	};

	window.addEventListener("resize", restore);
}

const BOOT_WAITS_AT_MOST_MS = 10_000;
const PAINT_FIRST_MS = 100;

function maybeBoot(): void {
	if (booted || workbenchContainer === undefined || init === undefined) {
		return;
	}

	booted = true;
	performance.mark("editor/boot");
	startupSays("vscode", "loading");
	const { files, workspaceFolder } = init;

	const bootSpan = paneLog.span("editor.workbench.workbench-entry.boot", { "files": files.length });
	const { "promise": bootOver, "resolve": bootDone } = Promise.withResolvers<void>();
	const outer = outerFiles(workbenchHub);
	const lentTo = lendFiles(workbenchHub, workspaceMounted.then(({ buffer }) => buffer));

	outer.catch(async function(error: unknown) {
		(await vscodeApi).window.showErrorMessage(`${errText(error)} Reload this one to ask again.`);
	});

	const mounting = bootOver.then(async () => installWorkspaceFs(files, paneLog, {
		"outer": await outer,
		"lentTo": lentTo,
		"hub": workbenchHub,
		"architecture": architecture,
		"unsaved": function(message) {
			void vscodeApi.then(async (vscode) => vscode.window.showErrorMessage(message));
		}
	})).catch((error: unknown) => {
		bootSpan.error("workspace zen-fs failed", {
			"error": errText(error)
		});

		return undefined;
	});

	void mounting.then(function(workspace) {
		startupSays("files", workspace === undefined
			? "failed"
			: "exited");
		mountedWorkspace({ "root": workspaceFolder ?? "/workspace", "buffer": workspace?.buffer });
	});
	holdFiles(mounting, workspaceFolder ?? "/workspace");
	// (beneath the workspace's own files: what it has in node_modules, a Pages or linked package, is its own)
	registerFileSystemOverlay(0, nodeModulesProvider(workspaceFolder ?? "/workspace"));
	setTimeout(bootDone, BOOT_WAITS_AT_MOST_MS);

	bootWithFallbackViewport(document.documentElement);

	// (a default a repository may override, as its tsconfig, is writable: one with none edits the default)
	const baseFiles = files.filter((file) => file.readonly === true).map((file) => (OVERRIDABLE_DEFAULTS.has(file.path.slice((workspaceFolder ?? "/workspace").length + 1))
		? { ...file, "readonly": false }
		: file));

	boot({
		"layout": "workbench",
		"container": workbenchContainer,
		"configurationDefaults": {
			"window.menuBarVisibility": "hidden",
			"window.customTitleBarVisibility": "never",
			"window.commandCenter": false,
			"workbench.layoutControl.enabled": false,
			"scm.diffDecorations": "none",
			"window.density.layout": "compact",
			"workbench.experimental.modernUIUppercaseViewHeaders": true
		},
		"hiddenViewContainers": ["workbench.view.scm", "workbench.view.extensions"],
		"windowIndicator": { "label": "", "command": "" },
		"files": baseFiles,
		"openEditors": [],
		"workspaceFolder": workspaceFolder,
		"configuration": configuration,
		"keybindings": keybindings,
		"onSave": (path, contents) => {
			workbenchHub.publish("workbench.save", { "path": path, "contents": contents });
			paneLog.info("saved", { "path": path, "bytes": contents.length });
		}
	})
		.then(async () => {
			bootSpan.info("monaco booted");
			startupSays("vscode", "exited");
			const publishColors = showVsCodeTheme(workbenchHub);

			setTimeout(bootDone, PAINT_FIRST_MS);
			await mounting;

			registerExtension({
				"name": "editor-defaults",
				"publisher": "brianjenkins94",
				"version": "0.0.1",
				"engines": { "vscode": "*" },
				"contributes": {
					// (TypeScript's extension runs a second server that only parses, about 85 MB, for what's asked while the other
					// loads a project: an editor opened in another's page waits for the one, F-240)
					"configurationDefaults": isPagesOwn()
						? settingsDefaults
						: {
								...settingsDefaults,
								"js/ts.tsserver.useSyntaxServer": "never",
								"typescript.tsserver.useSyntaxServer": "never"
							}
				}
			});

			const bridgeExt = builtIn(bridgeExtension, ExtensionHostKind.LocalProcess);
			const answered = Promise.withResolvers<void>();
			// (each workbench module's own extension, for what it declares: D-48)
			const own = {
				"bablr": ownApi(bablrExtension, answered.promise),
				"runFile": ownApi(runFileExtension, answered.promise),
				"debugger": ownApi(debuggerExtension, answered.promise, ["onDebug"]),
				"previewSession": ownApi(previewSessionExtension, answered.promise),
				"previewOpen": ownApi(previewOpenExtension, answered.promise),
				"tasks": ownApi(tasksExtension, answered.promise),
				"backlog": ownApi(backlogExtension, answered.promise),
				"decisions": ownApi(decisionsExtension, answered.promise),
				"architectureCheck": ownApi(architectureCheckExtension, answered.promise),
				"fileLinks": ownApi(fileLinksExtension, answered.promise),
				"outerFiles": ownApi(outerFilesExtension, answered.promise),
				"fsTrace": ownApi(fsTraceExtension, answered.promise),
				"vscodeTrace": ownApi(vscodeTraceExtension, answered.promise),
				"gitHistory": ownApi(gitHistoryExtension, answered.promise),
				"eslint": ownApi(eslintExtension, answered.promise),
				"removals": ownApi(removalsExtension, answered.promise),
				"stylesNeeded": ownApi(stylesNeededExtension, answered.promise),
				"testNotice": ownApi(testNoticeExtension, answered.promise),
				"codeTools": ownApi(codeToolsExtension, answered.promise)
			};

			bridgeExt.setAsDefaultApi().catch((error: unknown) => {
				bootSpan.error("setAsDefaultApi failed", {
					"error": errText(error)
				});
			});
			bridgeExt.getApi().then(async (api: unknown) => {
				wireWorkbenchHub(api as typeof import("vscode"), workbenchHub, paneLog);
				const git = installGitService(api as typeof import("vscode"), workbenchHub, paneLog, { "part": commitPart });

				installGitReview(workbenchHub, git);
				const remote = installGitPush(workbenchHub, paneLog);

				installGitHistory(await own.gitHistory, workbenchHub, remote);
				installPaneViews(api as typeof import("vscode"));
				installOuterFiles(await own.outerFiles);
				const onOuter = await outer.catch(() => undefined) !== undefined;
				const borrowed = borrow(workbenchHub, import.meta.url, [BABLR, ESLINT]).then((from) => from?.rpc);
				const bablr = installBablr(await own.bablr, workbenchHub, borrowed, paneLog);

				const previewEffects = installPreviewGate(api as typeof import("vscode"), workbenchHub, paneLog);
				const nodeRunner = createNodeRunner(api as typeof import("vscode"), workbenchHub, (await mounting)?.buffer, bablr, previewEffects, paneLog);

				installRunFile(await own.runFile, (await mounting)?.buffer, nodeRunner.runs, workbenchHub, paneLog);
				const eslint = installEslint(await own.eslint, (await mounting)?.buffer, borrowed, onOuter, paneLog);

				lend(workbenchHub, import.meta.url, { [BABLR]: bablr.lends, ...eslint !== undefined && { [ESLINT]: eslint.lends } });

				void announceWorkspaceSettings(api as typeof import("vscode"), workspaceFolder ?? "/workspace", await mounting);
				watchVersions(api as typeof import("vscode"));
				installDebugger(await own.debugger, (await mounting)?.buffer, workbenchHub, bablr, nodeRunner.runs, paneLog);
				installLiveRuns(api as typeof import("vscode"), paneLog);
				installRepositoryTools(api as typeof import("vscode"), (await mounting)?.buffer, workbenchHub, paneLog);
				installCapabilityConfirm(api as typeof import("vscode"), paneLog);
				installWaysInUsed(api as typeof import("vscode"), workbenchHub, bablr, paneLog);
				finishRunsSoon(workspaceFolder, bablr, paneLog);
				installDoing(api as typeof import("vscode"), workbenchHub, nodeRunner.runs);
				installPreviewSessions(await own.previewSession, nodeRunner, workbenchHub, paneLog);
				installPreviewReports(api as typeof import("vscode"), nodeRunner, workbenchHub);
				installPreviewOpen(await own.previewOpen, nodeRunner, workbenchHub, paneLog);

				setTerminalProcessFactory((fire, cwd) => createBashProcess(api as typeof import("vscode"), nodeRunner, workbenchHub, fire, cwd));
				serveTerminals(api as typeof import("vscode"), nodeRunner, workbenchHub, paneLog);
				installTasks(await own.tasks, nodeRunner, workbenchHub, paneLog);
				serveOrigin(workbenchHub, paneLog);
				installWorkspaceTools(api as typeof import("vscode"), workbenchHub, eslint?.fix);
				installEditorState(api as typeof import("vscode"), workbenchHub);
				workbenchHub.subscribe("error.reported", (reported) => {
					void (api as typeof import("vscode")).window.showWarningMessage(`Something went wrong in the editor, and it's been reported as ${(reported as { "id": string }).id}. Quote that if you get in touch about it.`);
				});
				installCodeReach(api as typeof import("vscode"), workbenchHub);
				installCodeTools(await own.codeTools, workbenchHub, git, eslint?.lint, paneLog);
				const backlog = backlogReader(api as typeof import("vscode"), paneLog);

				installTestsNeeded(api as typeof import("vscode"), workbenchHub, git, paneLog);
				installTestNotice(await own.testNotice, (await mounting)?.buffer, nodeRunner.runs, bablr, workbenchHub, paneLog);
				const removals = installRemovals(await own.removals, workbenchHub, paneLog);

				installSaves(api as typeof import("vscode"), (await mounting)?.buffer, nodeRunner.runs, removals, paneLog);
				installStylesNeeded(await own.stylesNeeded, workbenchHub, removals, paneLog);
				installBacklog(await own.backlog, workbenchHub, backlog);
				installDecisions(await own.decisions, workbenchHub, backlog);
				installFileLinks(await own.fileLinks, workbenchHub, paneLog);
				installFsTrace(workbenchHub, await own.fsTrace, paneLog);
				installVscodeTrace(workbenchHub, await own.vscodeTrace, paneLog);
				installArchitectureCheck(await own.architectureCheck, workbenchHub, architectureSeen, paneLog);
				reportWorkbenchMetrics(workbenchHub, (await mounting)?.buffer, architectureSeen, storeBuffers);
				followSystemTheme(api as typeof import("vscode"), workbenchHub, () => {
					publishColors?.();
				});
				answered.resolve();
				apiReady(api as typeof import("vscode"));
				bootSpan.info("the bridge's vscode api, for core");
				startupSays("tools", "exited");
				await loadContributedExtensions(api as typeof import("vscode"), paneLog);
				startupSays("extensions", "exited");
			}).catch((error: unknown) => {
				// (F5 and the palette aren't left waiting)
				answered.resolve();
				bootSpan.error("the bridge's setup failed", {
					"error": errText(error)
				});
				startupSays("tools", "failed");
				startupSays("extensions", "failed");
			});

			// (what runs observed, beside the code: in a web worker's host, as it asks core only by commands)
			builtIn(insightsExtension, ExtensionHostKind.LocalWebWorker);
			// (a run's values beside its code, from its debug session's events, D-14)
			builtIn(marginExtension, ExtensionHostKind.LocalWebWorker);
			// (each call that reaches a capability, where it's written, from TypeScript's server: F-61)
			builtIn(capabilitiesExtension, ExtensionHostKind.LocalWebWorker);
			// (the program as TypeScript's server reads it, and what each way into it reaches: F-67)
			builtIn(historyExtension, ExtensionHostKind.LocalWebWorker);
			bootSpan.info("extensions registered", {
				"extensions": [
					"bridge",
					"insights",
					"margin",
					"capabilities",
					"history"
				]
			});
			workbenchHub.publish("workbench.online");
			bootSpan.end();
			void onWorkbenchActivity((event) => {
				workbenchHub.publish("session.event", event);
			});
		})
		.catch((error: unknown) => {
			bootSpan.error("workbench boot failed", {
				"error": errText(error)
			});
			startupSays("vscode", "failed");
			bootSpan.end();
		});
}

const paneRpc = createRpcClient(workbenchHub);

void (async () => {
	for (;;) {
		try {
			performance.mark("editor/init-request");
			const data = await paneRpc.request("workbench.init", undefined, { "timeoutMs": 1500, "waitForResponderMs": 10_000 }) as Init;

			performance.mark("editor/init-received");

			init = {
				"files": data.files ?? [],
				"workspaceFolder": data.workspaceFolder
			};
			maybeBoot();

			return;
		} catch (error) {
			performance.mark("editor/init-retry", {
				"detail": String(error)
			});
			await new Promise((resolve) => {
				setTimeout(resolve, 250);
			});
		}
	}
})();

render(
	<Workbench
		onReady={(container) => {
			performance.mark("editor/container");
			workbenchContainer = container;
			maybeBoot();
		}}
	/>,
	document.body
);

followProjectSwitches(workbenchHub, async (project) => {
	const vscode = await vscodeApi;

	if (onOuterFiles()) {
		startupSays("repository", "failed");
		void vscode.window.showErrorMessage("These are the files of the editor this one is in, so a repository is loaded or closed there.");

		return;
	}

	// (a load cut short, as one past the buffer is, leaves the workspace no repository's until it's loaded again)
	const { back, kept } = await openProject(vscode, init?.workspaceFolder ?? "/workspace", paneLog, project).catch((error: unknown) => {
		startupSays("repository", "failed");
		void vscode.window.showErrorMessage(`The repository didn't finish loading (${error instanceof Error
			? error.message
			: String(error)}). Load it again from GitHub.`);

		throw error;
	});

	startupSays("repository", "exited");

	if (kept === NONE) {
		void vscode.window.showInformationMessage("Your files that were in no repository are kept in this browser. Close, in the GitHub panel, brings them back.");
	}

	if (back !== undefined) {
		void vscode.window.showInformationMessage(saidBack(back));
		workbenchHub.publish("project.back", { "repo": back.repo });
	}

	await followLink(vscode, workbenchHub, paneLog);
}, paneLog);

paneLog.info("pane ready", { "pane": paneId });
