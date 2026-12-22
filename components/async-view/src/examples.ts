import { asyncView } from "./async-view";
import "theme/page";

const paragraph = (text: string) => Object.assign(document.createElement("p"), { "textContent": text });

export const examples = {
	"Loading": () => asyncView({ "busy": true }),
	"It came": () => asyncView({
		"children": [
			paragraph("41 users")
		]
	}),
	"Read again, over what came": () => asyncView({
		"busy": true,
		"children": [
			paragraph("41 users")
		]
	}),
	"It failed": () => asyncView({ "problem": "Your roles don't include this.", "busy": true, "empty": "None yet." }),
	"There's nothing": () => asyncView({ "empty": "None yet." }),
	"There's nothing on a whole page": () => asyncView({ "empty": "Nothing open", "about": "What's been dealt with is under Closed." })
};
