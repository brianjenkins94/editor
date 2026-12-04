import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import { keepEnvelope, keepReach } from "../spec/run";

export function installRunFile(vscode: typeof vscodeApi, parent: Logger): void {
	const output = vscode.window.createOutputChannel("Run File");

	vscode.commands.registerCommand("editor.run.file", async function() {
		using span = parent.span("editor.run.file");
		const document = vscode.window.activeTextEditor?.document;

		if (document === undefined) {
			void vscode.window.showErrorMessage("Run File runs the file open in the editor, and none is.");

			return;
		}

		output.clear();
		output.show(true);

		// (TypeScript is 9 MB: it loads when a file is first run, not with the workbench)
		const { run } = await import("@brianjenkins94/tsval");
		const startedAt = new Date().toISOString();
		const result = run(document.getText(), {
			"globals": {
				"console": {
					"log": function(...values: unknown[]) {
						output.appendLine(values.map(String).join(" "));
					}
				}
			}
		});
		const { ran } = result;

		if ("error" in result) {
			const threw = result.error instanceof Error
				? result.error.message
				: JSON.stringify(result.error);

			span.error("the program threw", { "error": threw });
			output.appendLine(threw);
		}

		// A file outside the workspace, or not yet saved, is run but not kept: a run's entry is a file in the repository.
		const root = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.path;

		if (root === undefined) {
			return;
		}

		const entry = document.uri.path.slice(root.length + 1);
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
				"ran": { [entry]: ran }
			}
		], kept.endedAt);
		span.end({ "entry": entry, "lines": ran.length });
	});
}
