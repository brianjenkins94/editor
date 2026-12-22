import { browserFrame } from "./browser-frame";
import "theme/page";

const pageOf = (text: string) => "data:text/plain," + encodeURIComponent(text);

export const examples = {
	"It goes where it's told": function() {
		const site = browserFrame({
			"label": "A site",
			"address": "localhost:3000/",
			"src": pageOf("home"),
			"onGo": function(event) {
				const { detail } = event as CustomEvent<string>;

				site.setAttribute("src", pageOf(detail));
				site.addEventListener("arrive", () => { site.setAttribute("address", "localhost:3000/" + detail); }, { "once": true });
			}
		});

		return site;
	},
	"No address, and something docked": () => browserFrame({
		"label": "A report",
		"src": pageOf("41 passed"),
		"children": [
			Object.assign(document.createElement("div"), { "textContent": "Docked under it" })
		]
	})
};
