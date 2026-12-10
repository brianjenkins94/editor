import { createRpcClient } from "@brianjenkins94/hub";
import * as vscode from "vscode";
import { bridgeHub } from "./hub";

// Git: Push pushes the commits waiting to be pushed, as the changes panel's Push does (D-34): the shell pushes them, as it
// holds who's signed in and the repository the workspace came from.
export function registerGitPush(context: vscode.ExtensionContext): void {
	const rpc = createRpcClient(bridgeHub);

	context.subscriptions.push(vscode.commands.registerCommand("editor.git.push", async function() {
		const done = await vscode.window.withProgress({ "location": vscode.ProgressLocation.Notification, "title": "Pushing" }, async () => (rpc.request("git.pushWaiting", undefined, { "timeoutMs": 600_000, "waitForResponderMs": 3000 }) as Promise<{ "said": string; "failed": boolean }>).catch((error: unknown) => ({
			"said": error instanceof Error
				? error.message
				: "The push failed.",
			"failed": true
		})));

		void (done.failed
			? vscode.window.showErrorMessage(done.said)
			: vscode.window.showInformationMessage(done.said));
	}));
}
