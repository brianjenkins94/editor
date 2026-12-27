import { activityLine } from "./activity-line";
import "theme/page";

export const examples = {
	"Going": () => activityLine({ "text": "Building the site", "busy": true }),
	"Partway, with more after it": () => activityLine({
		"text": "Testing add.ts",
		"busy": true,
		"progress": 40,
		"note": "12 of 30, 3 more"
	}),
	"Waiting on you": () => activityLine({
		"text": "Testing add.ts",
		"busy": true,
		"wanted": "2 for you"
	}),
	"The last one done": () => activityLine({ "text": "Tested add.ts", "icon": "circle-check" }),
	"Longer than it has room for": () => activityLine({
		"text": "Testing what every file under packages/ could do without, one after another",
		"busy": true,
		"progress": 80,
		"note": "3 more",
		"wanted": "1 for you"
	})
};
