if (location.pathname.endsWith("/__vscode__/host.html")) {
	const { startWorkbench } = await import("./workbench");

	await startWorkbench();
} else if (window.parent === window && !crossOriginIsolated) {
	const { isolate } = await import("./shell/isolation");

	await isolate();
} else if (window.parent === window) {
	const { renderShell } = await import("./shell");

	renderShell();
} else {
	const { startApp } = await import("./app");

	startApp();
}
