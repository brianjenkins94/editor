// No page loads this: tsc checks what the published types take, and what they refuse.
import type { AppWindow } from "@brianjenkins94/app-window";
import type { IconButton } from "@brianjenkins94/icon-button";
import { appWindow, definition } from "@brianjenkins94/app-window";
import { iconButton, definition as iconButtonDefinition } from "@brianjenkins94/icon-button";
import { vscodeTheme } from "@brianjenkins94/vscode-theme";

export const made: AppWindow = appWindow({
	"label": "x",
	"collapsed": false,
	"storageKey": "x",
	"bodyHeight": 10,
	"headerActions": [
		"a",
		document.createElement("b")
	],
	"children": [],
	"onCollapse": (event: Event) => event.type
});
export const stop: () => void = vscodeTheme(document.body);
export const tag: "app-window" = definition.tag;
export const iconButtonTag: "icon-button" = iconButtonDefinition.tag;
export const button: IconButton = iconButton({
	"icon": "play",
	"label": "Run",
	"disabled": true,
	"pressed": false
});

made.collapsed = true;

// @ts-expect-error a misspelt attribute
appWindow({ "lable": "x" });
appWindow({
	// @ts-expect-error a handler for an event it doesn't fire
	"onClosed": () => undefined
});
// @ts-expect-error a misspelt attribute
iconButton({ "lable": "x" });
appWindow({
	// @ts-expect-error a slot takes an array
	"children": document.createElement("div")
});
