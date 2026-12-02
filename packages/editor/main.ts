import { startApp } from "./app";
import { renderShell } from "./shell";
import { startWorkbench } from "./workbench";

if (location.pathname.endsWith("/__vscode__/host.html")) {
	void startWorkbench();
} else if (window.parent === window) {
	renderShell();
} else {
	startApp();
}
