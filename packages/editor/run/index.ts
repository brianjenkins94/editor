import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { Ended, Said, Started } from "./worker";
import { linesRan } from "../shared/coverage";
import { keepEnvelope, keepReach } from "../spec/run";

export function installRunFile(vscode: typeof vscodeApi, buffer: SharedArrayBuffer | undefined, parent: Logger): void {
	const output = vscode.window.createOutputChannel("Run File");

	vscode.commands.registerCommand("editor.run.file", async function() {
		using span = parent.span("editor.run.file");
		const document = vscode.window.activeTextEditor?.document;

		if (document === undefined) {
			void vscode.window.showErrorMessage("Run File runs the file open in the editor, and none is.");

			return;
		}

		if (document.isUntitled) {
			void vscode.window.showErrorMessage("Run File runs a file from the disk, and this one hasn't been saved.");

			return;
		}

		if (buffer === undefined) {
			void vscode.window.showErrorMessage("Run File runs a program in a worker, which reads the workspace the editor shares with it, and this page can't share it: it isn't cross-origin isolated.");

			return;
		}

		// (tsval reads the file and what it imports from the disk, so what's run is what's saved)
		if (document.isDirty) {
			await document.save();
		}

		output.clear();
		output.show(true);

		const cwd = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.path ?? "/";
		const startedAt = new Date().toISOString();
		const result = await vscode.window.withProgress({ "location": vscode.ProgressLocation.Notification, "title": `Run File ${document.uri.path.slice(cwd.length + 1)}`, "cancellable": true }, async function(_progress, cancelled) {
			const worker = new Worker(new URL("./worker.ts", import.meta.url), { "type": "module" });
			const { "promise": ended, resolve, reject } = Promise.withResolvers<Ended | undefined>();

			worker.addEventListener("message", function(event: MessageEvent) {
				const said = event.data as Said;

				if ("log" in said) {
					output.appendLine(said.log);
				} else {
					resolve(said);
				}
			});
			worker.addEventListener("error", (event) => {
				reject(new Error(event.message));
			});
			cancelled.onCancellationRequested(() => {
				resolve(undefined);
			});
			worker.postMessage({ "path": document.uri.path, "cwd": cwd, "buffer": buffer } satisfies Started);

			try {
				return await ended;
			} finally {
				worker.terminate();
			}
		});

		// (a stopped program is not kept: its worker is gone, and with it what it ran)
		if (result === undefined) {
			span.end({ "stopped": true });
			output.appendLine("Stopped.");

			return;
		}

		if ("error" in result) {
			span.error("the program threw", { "error": result.error });
			output.appendLine(result.error);
		}

		// A file outside the workspace is run but not kept: a run's entry is a file in the repository.
		const root = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.path;

		if (root === undefined) {
			return;
		}

		const entry = document.uri.path.slice(root.length + 1);
		// (the program's lines, and the editor's own that ran it: tsval's and almostnode's)
		const ran = linesRan([
			{ "realm": "run", "ran": result.counted }
		], Object.fromEntries(Object.entries(result.ran).filter(([file]) => file.startsWith(root + "/")).map(([file, lines]) => [
			file.slice(root.length + 1),
			lines
		])));
		const { "run": kept } = await keepEnvelope(root, {
			"id": crypto.randomUUID(),
			"title": `Run File ${entry}`,
			"entry": entry,
			"startedAt": startedAt,
			"endedAt": new Date().toISOString(),
			"exit": "error" in result
				? 1
				: 0
		});

		await keepReach(root, (test) => test.name === "run|" + entry, [
			{
				"file": entry,
				"name": "run|" + entry,
				"ran": ran
			}
		], kept.endedAt);
		span.end({ "entry": entry, "files": Object.keys(ran).length });
	});
}
