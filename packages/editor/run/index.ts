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

		if (document.isUntitled) {
			void vscode.window.showErrorMessage("Run File runs a file from the disk, and this one hasn't been saved.");

			return;
		}

		// (tsval reads the file and what it imports from the disk, so what's run is what's saved)
		if (document.isDirty) {
			await document.save();
		}

		output.clear();
		output.show(true);

		// (TypeScript is 9 MB: it loads when a file is first run, not with the workbench)
		const [{ run }, { Runtime }] = await Promise.all([import("@brianjenkins94/tsval"), import("almostnode/runtime")]);
		// A package or built-in the program imports runs in almostnode, not stepped, reading the workspace as the program
		// does. It shares the workbench's page, so it leaves the page's globals alone.
		const packages = new Runtime(undefined, {
			"cwd": vscode.workspace.getWorkspaceFolder(document.uri)?.uri.path ?? "/",
			"sharesPage": true
		});
		const startedAt = new Date().toISOString();
		const result = await run(document.uri.path, {
			"globals": {
				"console": {
					"log": function(...values: unknown[]) {
						output.appendLine(values.map(String).join(" "));
					}
				}
			},
			"load": (specifier, from) => packages.requireFrom(from)(specifier)
		});

		if ("error" in result) {
			const threw = result.error instanceof Error
				? result.error.message
				: JSON.stringify(result.error);

			span.error("the program threw", { "error": threw });
			output.appendLine(threw);
		}

		// A file outside the workspace is run but not kept: a run's entry is a file in the repository.
		const root = vscode.workspace.getWorkspaceFolder(document.uri)?.uri.path;

		if (root === undefined) {
			return;
		}

		const entry = document.uri.path.slice(root.length + 1);
		const ran = Object.fromEntries(Object.entries(result.ran).filter(([file]) => file.startsWith(root + "/")).map(([file, lines]) => [
			file.slice(root.length + 1),
			lines
		]));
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
