import { appWindow } from "./app-window";
import "theme/components/button";
import "theme/page";

const button = (text: string, set = {}) => Object.assign(document.createElement("wa-button"), { "size": "s", "textContent": text, ...set });
const line = (text: string) => Object.assign(document.createElement("div"), { "textContent": text });

export const examples = {
	"A window, kept where it's left": function() {
		const shown = appWindow({
			"label": "Preview",
			"closable": true,
			"width": 420,
			"bodyHeight": 160,
			"initialLeft": 24,
			"initialTop": 200,
			"storageKey": "app-window-example",
			"headerActions": [
				button("Reload", { "appearance": "plain" })
			],
			"children": [
				line("Its body.")
			],
			"onClose": () => { shown.remove(); }
		});

		return shown;
	},
	"Collapsed": () => appWindow({
		"label": "Console",
		"collapsed": true,
		"width": 300,
		"bodyHeight": 160,
		"initialLeft": 24,
		"initialTop": 440,
		"children": [
			line("Its body too.")
		]
	})
};
