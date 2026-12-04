import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";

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

		try {
			run(document.getText(), {
				"globals": {
					"console": {
						"log": function(...values: unknown[]) {
							output.appendLine(values.map(String).join(" "));
						}
					}
				}
			});
		} catch (error) {
			span.error("the program threw", {
				"error": error instanceof Error
					? error.message
					: String(error)
			});
			output.appendLine(error instanceof Error
				? error.message
				: String(error));
		}
	});
}
