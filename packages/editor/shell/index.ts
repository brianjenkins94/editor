import { createHub, windowTransport } from "@brianjenkins94/hub";

export function renderShell(): void {
	const hub = createHub({ "id": "shell" });
	const frame = document.createElement("iframe");

	frame.title = "editor";
	frame.src = location.href;
	document.body.append(frame);

	hub.link(windowTransport(() => frame.contentWindow));
}
