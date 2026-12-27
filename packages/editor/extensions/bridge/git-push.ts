import { createRpcClient } from "@brianjenkins94/hub";
import * as vscode from "vscode";
import { bridgeHub } from "./hub";

// Git: Push pushes the commits waiting to be pushed, as the changes panel's Push does (D-34): the shell pushes them, as it
// holds who's signed in and the repository the workspace came from.
export function registerGitPush(context: vscode.ExtensionContext): void {
	const rpc = createRpcClient(bridgeHub);

	context.subscriptions.push(vscode.commands.registerCommand("editor.git.push", async function() {
		void vscode.commands.executeCommand("editor.does", "push", { "title": "Pushing", "state": "running" });

		const done = await (rpc.request("git.pushWaiting", undefined, { "timeoutMs": 600_000, "waitForResponderMs": 3000 }) as Promise<{ "said": string; "failed": boolean }>).catch((error: unknown) => ({
			"said": error instanceof Error
				? error.message
				: "The push failed.",
			"failed": true
		}));

		void vscode.commands.executeCommand("editor.does", "push", undefined);

		void (done.failed
			? vscode.window.showErrorMessage(done.said)
			: vscode.window.showInformationMessage(done.said));
	}));
}
