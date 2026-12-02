import { createHub, windowTransport } from "@brianjenkins94/hub";
import { editorFrame, injectGlobals } from "theme/styles/shell";

export function renderShell(): void {
	const hub = createHub({ "id": "shell" });
	const frame = document.createElement("iframe");

	injectGlobals();
	frame.className = editorFrame();
	frame.title = "editor";
	frame.src = location.href;
	document.body.append(frame);

	hub.link(windowTransport(() => frame.contentWindow));
}
