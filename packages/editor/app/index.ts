import { createHub, windowTransport } from "@brianjenkins94/hub";
import { editorFrame, injectGlobals } from "theme/styles/shell";

export function startApp(): void {
	const hub = createHub({ "id": "app" });
	const frame = document.createElement("iframe");

	injectGlobals();
	frame.className = editorFrame();
	frame.title = "workbench";
	const repo = location.pathname.slice(new URL(document.baseURI).pathname.length);

	frame.src = new URL("__vscode__/host.html" + (repo === ""
		? ""
		: "?repo=" + repo), document.baseURI).href;
	document.body.append(frame);

	hub.link(windowTransport(window.parent));
	hub.link(windowTransport(() => frame.contentWindow));
}
