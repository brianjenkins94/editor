import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import { onLoaded, ownEditor } from "../shared/coverage";

// (a program the debugger runs: a JavaScript or TypeScript file, not a declaration file)
const PROGRAM = /(?<!\.d)\.[cm]?[jt]sx?$/u;

// (how long after a save its run starts, so a burst of saves runs once)
const SAVED = 250;

// (how long a live run goes on: by then it's shown what it does, and one that doesn't end, a server or one reading its
// input, would hold F5 to it, D-33)
const LIVE_FOR = 5000;

const programOf = (session: vscodeApi.DebugSession): string => String(session.configuration["program"]);

// The program you're editing runs again each time you save it, live (F-59): a debug session started without debugging,
// so no breakpoint stops it, and without its toolbar, status bar, view or Debug Console, whose values show in the Margin
// once it ends. It asks nothing (D-17). It stops after a few seconds (D-33), an edit stops it, and your own run of the file
// stops it and holds off the next. A page's module isn't run beside its page: the page has the edit, and without one the
// module fails, in place of what the page saw.
export function installLiveRuns(vscode: typeof vscodeApi, parent: Logger): void {
	// (each program's live run while it runs, and your own runs, by their sessions)
	const running = new Map<string, vscodeApi.DebugSession>();
	const starting = new Set<string>();
	const yours = new Map<string, string>();
	// (what a page has loaded, while anything of yours still runs, as its server does)
	const paged = new Set<string>();
	let saved: ReturnType<typeof setTimeout> | undefined;

	onLoaded(`${ownEditor()}:preview-`, function(files) {
		for (const file of files) {
			paged.add(`${vscode.workspace.workspaceFolders?.[0]?.uri.path ?? "/workspace"}/${file}`);
		}
	});

	function stop(path: string): void {
		const session = running.get(path);

		if (session !== undefined) {
			running.delete(path);
			void vscode.debug.stopDebugging(session);
		}
	}

	async function start(path: string): Promise<void> {
		if ([
			...yours.values()
		].includes(path) || running.has(path) || starting.has(path)) {
			return;
		}

		using span = parent.span("editor.run.live.start", { "path": path });

		starting.add(path);

		try {
			const started = await vscode.debug.startDebugging(undefined, {
				"type": "tsval",
				"request": "launch",
				"name": `${path.split("/").pop()} (live)`,
				"program": path,
				"internalConsoleOptions": "neverOpen",
				"__live": true
			}, {
				"noDebug": true,
				"suppressDebugToolbar": true,
				"suppressDebugStatusbar": true,
				"suppressDebugView": true,
				"suppressSaveBeforeStart": true
			});

			span.end({ "started": started });
		} finally {
			starting.delete(path);
		}
	}

	vscode.debug.onDidStartDebugSession(function(session) {
		const path = programOf(session);

		if (session.configuration["__live"] !== true) {
			yours.set(session.id, path);
			stop(path);
		} else if ([
			...yours.values()
		].includes(path)) {
			void vscode.debug.stopDebugging(session);
		} else {
			running.set(path, session);
			setTimeout(function() {
				if (running.get(path)?.id === session.id) {
					stop(path);
				}
			}, LIVE_FOR);
		}
	});
	vscode.debug.onDidTerminateDebugSession(function(session) {
		const path = programOf(session);

		yours.delete(session.id);

		if (running.get(path)?.id === session.id) {
			running.delete(path);
		}
	});
	vscode.workspace.onDidChangeTextDocument(function({ document, contentChanges }) {
		if (contentChanges.length > 0 && document.uri.scheme === "file" && PROGRAM.test(document.uri.path)) {
			stop(document.uri.path);
		}
	});
	vscode.workspace.onDidSaveTextDocument(function(document) {
		if (document.uri.scheme !== "file" || !PROGRAM.test(document.uri.path) || document !== vscode.window.activeTextEditor?.document) {
			return;
		}

		if (yours.size === 0) {
			paged.clear();
		}

		if (paged.has(document.uri.path)) {
			return;
		}

		clearTimeout(saved);
		saved = setTimeout(function() {
			stop(document.uri.path);
			void start(document.uri.path);
		}, SAVED);
	});
}
