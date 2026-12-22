import { paneTabs } from "./pane-tabs";
import "theme/page";

export const examples = {
	"Three views and four runs": function() {
		const tabs = paneTabs({
			"view": "margin",
			"run": "3",
			"onView": (event) => { tabs.setAttribute("view", (event as CustomEvent<string>).detail); },
			"onRun": (event) => { tabs.setAttribute("run", (event as CustomEvent<string>).detail); }
		});

		tabs.views = [
			{ "id": "margin", "label": "Margin", "title": "What each line came to" },
			{ "id": "steps", "label": "Steps" },
			{ "id": "purity", "label": "Purity", "disabled": true }
		];
		tabs.runs = [
			{ "id": "1", "title": "Run at 9:02: crashed", "state": "crashed" },
			{ "id": "2", "title": "Run at 9:04: stopped", "state": "stopped" },
			{ "id": "3", "title": "Run at 9:10", "state": "ran" },
			{ "id": "4", "title": "Running" }
		];

		return tabs;
	}
};
