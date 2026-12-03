import type { Transport } from "@brianjenkins94/hub";
import { createHub, windowTransport } from "@brianjenkins94/hub";
import { boot, ExtensionHostKind, registerExtension, registerFileSystemOverlay } from "@brianjenkins94/monaco-vscode-api/main";
import { mountCss } from "theme/styles/workbench";
import bridgeManifest from "../extensions/bridge/package.json";
import tsvalManifest from "../extensions/tsval/package.json";
import { loadRepository } from "../shared/repository";
import { mountWorkspace } from "../shared/workspace";
import { workspaceProvider } from "./workspace";

function loadExtension(manifest: typeof bridgeManifest | typeof tsvalManifest) {
	const extension = registerExtension(manifest, ExtensionHostKind.LocalProcess);

	extension.registerFileUrl("./extension.js", new URL("../extensions/" + manifest.name + "/extension.js", location.href).href);

	return extension;
}

export async function startWorkbench(): Promise<void> {
	const hub = createHub({ "id": "workbench" });
	const container = document.createElement("div");

	hub.link(windowTransport(window.parent));

	container.className = mountCss();
	document.body.append(container);

	const workspace = await mountWorkspace(new SharedArrayBuffer(128 * 1024 * 1024));
	const files = workspaceProvider(workspace);

	registerFileSystemOverlay(2, files.provider);

	await boot({ "layout": "workbench", "container": container });

	const api = await loadExtension(bridgeManifest).getApi();
	const bridge = api.extensions.getExtension<Transport>("brianjenkins94.bridge");

	hub.link(await bridge.activate());

	loadExtension(tsvalManifest);

	const repo = new URLSearchParams(location.search).get("repo");

	if (repo !== null) {
		await loadRepository(workspace, repo);
		files.added(workspace.readdirSync("/workspace").map((name) => "/workspace/" + name));
	}
}
