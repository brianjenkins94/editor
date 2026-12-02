import type { Transport } from "@brianjenkins94/hub";
import { createHub, windowTransport } from "@brianjenkins94/hub";
import { boot, ExtensionHostKind, registerExtension } from "@brianjenkins94/monaco-vscode-api/main";
import { mountCss } from "theme/styles/workbench";
import bridgeManifest from "../extensions/bridge/package.json";

export async function startWorkbench(): Promise<void> {
	const hub = createHub({ "id": "workbench" });
	const container = document.createElement("div");

	hub.link(windowTransport(window.parent));

	container.className = mountCss();
	document.body.append(container);

	await boot({ "layout": "workbench", "container": container });

	const bridge = registerExtension(bridgeManifest, ExtensionHostKind.LocalProcess);

	bridge.registerFileUrl("./extension.js", new URL("../extensions/bridge/extension.js", location.href).href);

	const api = await bridge.getApi();
	const extension = api.extensions.getExtension<Transport>("brianjenkins94.bridge");

	hub.link(await extension.activate());
}
