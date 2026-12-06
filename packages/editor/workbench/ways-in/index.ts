import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { Bablr } from "../../bablr";
import { onCommandRun } from "@brianjenkins94/monaco-vscode-api/main";
import { startRun } from "../runs";
import { waysIn } from "./used";

const KEEP_EVERY_MS = 10 * 60_000;

export function installWaysInUsed(vscode: typeof vscodeApi, bablr: Bablr, parent: Logger): void {
	// (the editor as it's used is one run, from when it starts, kept again as it goes; started once there's a workspace)
	const ways = waysIn(() => vscode.workspace.workspaceFolders?.[0]?.uri.path, (root) => startRun(root, {
		"title": "This editor, as used",
		"entry": "packages/editor",
		"runtime": "preview",
		"lasts": true
	}, bablr, parent), parent);

	void onCommandRun(function(command) {
		const finished = ways.ran(command);

		return () => {
			void finished();
		};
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
