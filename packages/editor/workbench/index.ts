import type { Transport } from "@brianjenkins94/hub";
import { createHub, windowTransport } from "@brianjenkins94/hub";
import { boot, ExtensionHostKind, registerExtension } from "@brianjenkins94/monaco-vscode-api/main";
import bridgeManifest from "../extensions/bridge/package.json";

export async function startWorkbench(): Promise<void> {
	const hub = createHub({ "id": "workbench" });

	hub.link(windowTransport(window.parent));

	await boot({ "layout": "workbench" });

	const bridge = registerExtension(bridgeManifest, ExtensionHostKind.LocalProcess);

	bridge.registerFileUrl("./extension.js", new URL("../extensions/bridge/extension.js", location.href).href);

	const api = await bridge.getApi();
	const extension = api.extensions.getExtension<Transport>("brianjenkins94.bridge");

	hub.link(await extension.activate());
}
