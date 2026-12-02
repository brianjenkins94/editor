import type { Transport } from "@brianjenkins94/hub";
import type * as vscode from "vscode";
import { createHub, pipe } from "@brianjenkins94/hub";

export function activate(context: vscode.ExtensionContext): Transport {
	const hub = createHub({ "id": "bridge" });
	const [bridgeEnd, workbenchEnd] = pipe();

	context.subscriptions.push({
		"dispose": hub.link(bridgeEnd)
	});

	return workbenchEnd;
}
