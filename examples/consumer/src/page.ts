import { appWindow } from "@brianjenkins94/app-window";

export function page(title: string, controls: Node[]) {
	const heading = document.createElement("h1");
	const label = document.createElement("div");
	const snippet = document.createElement("code");
	const body = document.createElement("div");
	const status = document.createElement("p");

	heading.textContent = title;
	label.className = "wa-caption-xs";
	label.textContent = "Some controls";
	snippet.textContent = "appWindow({ \"label\": \"A window\", \"closable\": true, … })";
	body.append(snippet);
	status.id = "status";
	status.textContent = "The window is open.";

	const win = appWindow({
		"label": "A window",
		"closable": true,
		"width": 420,
		"bodyHeight": 120,
		"initialLeft": 24,
		"initialTop": 220,
		"headerActions": ["actions"],
		"children": [body],
		"onClose": function() {
			win.remove();
			status.textContent = "The window was closed.";
		}
	});

	document.body.append(heading, label, ...controls, status, win);
}
