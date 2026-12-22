import { clippedText } from "./clipped-text";
import "theme/page";

export const examples = {
	"Cut short": () => clippedText({
		"label": "Output",
		"lines": 5,
		"text": Array.from({ "length": 30 }, (_, at) => "Line " + String(at + 1)).join("\n")
	}),
	"One line over, so whole": () => clippedText({ "label": "Output", "lines": 2, "text": "One\nTwo\nThree" }),
	"Short": () => clippedText({ "label": "Output", "text": "One line." }),
	"With no label": () => clippedText({ "text": "One line." })
};
