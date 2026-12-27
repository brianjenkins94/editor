import { toolbarPopover } from "./toolbar-popover";
import "theme/components/button";
import "theme/page";

export const examples = {
	"Closed by what's in it": function() {
		const done = Object.assign(document.createElement("wa-button"), { "size": "s", "textContent": "Done" });
		const popover = toolbarPopover({
			"icon": "git-branch",
			"label": "Switch branch",
			"heading": "Branches",
			"children": [
				Object.assign(document.createElement("span"), { "textContent": "main" }),
				done
			]
		});

		done.addEventListener("click", () => { popover.removeAttribute("open"); });

		return popover;
	},
	"Opened by something of its own": () => toolbarPopover({
		"heading": "Downloads",
		"wide": true,
		"trigger": [
			Object.assign(document.createElement("wa-button"), { "size": "s", "textContent": "3 downloading" })
		],
		"children": [
			Object.assign(document.createElement("span"), { "textContent": "photos.zip" })
		]
	}),
	"Only something to read": () => toolbarPopover({
		"icon": "bug",
		"label": "What went wrong",
		"heading": "What went wrong",
		"children": [
			Object.assign(document.createElement("span"), { "textContent": "The disk is full." })
		]
	})
};
