import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { Bablr } from "../../bablr";
import { onCommandRun, onWorkbenchActivity } from "@brianjenkins94/monaco-vscode-api/main";
import { startRun } from "../runs";
import { waysIn } from "./used";

const KEEP_EVERY_MS = 10 * 60_000;
const VIEW_RENDERS_MS = 1000;

export function installWaysInUsed(vscode: typeof vscodeApi, hub: Hub, bablr: Bablr, parent: Logger): void {
	// (the editor as it's used is one run, from when it starts, kept again as it goes; started once there's a workspace)
	const ways = waysIn(() => vscode.workspace.workspaceFolders?.[0]?.uri.path, (root) => startRun(root, {
		"title": "This editor, as used",
		"entry": "packages/editor",
		"runtime": "preview",
		"lasts": true
	}, bablr, parent), parent);

	void onCommandRun(function(command) {
		const finished = ways.ran(`command|${command}`);

		return () => {
			void finished();
		};
	});

	// A hub request the workbench serves, a button's in the shell or an agent's tool, from its start to its reply. (the hub
	// traces each request it serves, so what traced them before goes on)
	const traced = hub.rpcTracer;

	hub.rpcTracer = {
		"call": (name) => traced?.call(name) ?? { "end": () => undefined },
		"serve": function(name, traceContext, from) {
			const tracing = traced?.serve(name, traceContext, from);
			const finished = ways.ran(`hub request|${name}`);

			return {
				"end": function(error) {
					tracing?.end(error);
					void finished();
				}
			};
		}
	};

	// A view shown, from when it shows until its body has rendered: VS Code says nothing when that is, so a second after.
	void onWorkbenchActivity(function(event) {
		if (event.name === "pane.opened") {
			const finished = ways.ran(`view|${event.detail}`);

			setTimeout(() => {
				void finished();
			}, VIEW_RENDERS_MS);
		}
	});

	setInterval(() => {
		void ways.keep();
	}, KEEP_EVERY_MS);
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "hidden") {
			void ways.keep();
		}
	});
}
