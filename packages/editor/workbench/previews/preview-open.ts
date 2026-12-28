import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { OwnExtension } from "../extensions";
import type { NodeRunner } from "../programs/node-runner";
import { requestOnce } from "@brianjenkins94/hub";
import { log } from "@brianjenkins94/util/logger";

export const previewOpenExtension: OwnExtension = {
	"name": "preview-open",
	"contributes": {
		"commands": [
			{
				"command": "editor.preview.open",
				"title": "Open a Window onto a Port…",
				"category": "Preview"
			}
		]
	}
};

// Preview: Open a Window onto a Port…, a port a run serves picked from them, or another typed: the shell opens the window
// (F-96). Given a port, as an agent's tool gives one, it opens that one.
export function installPreviewOpen(vscode: typeof vscodeApi, runner: NodeRunner, hub: Hub, parent: Logger = log): void {
	vscode.commands.registerCommand("editor.preview.open", async function(given?: number) {
		using span = parent.span("editor.workbench.previews.preview-open.open");
		const served = runner.runs.list().filter((run) => run.state === "running" && run.port !== undefined);
		const another = { "label": "Another port…", "port": undefined as number | undefined };
		const picked = given === undefined
			? await vscode.window.showQuickPick([
					...served.map((run) => ({ "label": `:${String(run.port)}`, "description": run.title, "port": run.port })),
					another
				], { "title": "Open a Window onto a Port", "placeHolder": "The port a run serves" })
			: { "port": given };

		if (picked === undefined) {
			return;
		}

		const typed = picked.port === undefined
			? await vscode.window.showInputBox({
					"title": "Open a Window onto a Port",
					"prompt": "The port",
					"validateInput": (value) => (/^\d+$/u.test(value.trim())
						? undefined
						: "A port's number")
				})
			: String(picked.port);

		if (typed === undefined) {
			return;
		}

		span.info("opened", {
			"port": Number(typed)
		});
		await requestOnce(hub, "preview.open", {
			"port": Number(typed)
		}, { "timeoutMs": 10_000 });
	});
}
