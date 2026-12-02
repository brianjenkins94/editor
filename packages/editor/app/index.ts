import { createHub, windowTransport } from "@brianjenkins94/hub";
import { editorFrame, injectGlobals } from "theme/styles/shell";

export function startApp(): void {
	const hub = createHub({ "id": "app" });
	const frame = document.createElement("iframe");

	injectGlobals();
	frame.className = editorFrame();
	frame.title = "workbench";
	frame.src = new URL("__vscode__/host.html", location.href).href;
	document.body.append(frame);

	hub.link(windowTransport(window.parent));
	hub.link(windowTransport(() => frame.contentWindow));
}
