import { iconRail } from "./icon-rail";
import "theme/page";

export const examples = {
	"Two things to show": () => Object.assign(iconRail(), {
		"items": [
			{
				"id": "changes",
				"icon": "panel-right",
				"label": "Changes",
				"hint": "Expand changes panel"
			},
			{ "id": "agent", "icon": "bot", "label": "Agent" }
		]
	})
};
