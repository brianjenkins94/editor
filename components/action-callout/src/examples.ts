import { actionCallout } from "./action-callout";
import "theme/page";

const button = (text: string, set = {}) => Object.assign(document.createElement("wa-button"), { "size": "s", "textContent": text, ...set });

export const examples = {
	"Asks": () => actionCallout({
		"label": "Replace the file that's there?",
		"children": [
			button("Replace", { "value": "replace" }),
			button("Keep both", { "value": "keep", "appearance": "plain" })
		]
	}),
	"Asks about something dangerous": () => actionCallout({
		"label": "Delete it for good?",
		"variant": "danger",
		"children": [
			button("Delete", { "value": "delete", "variant": "danger" }),
			button("Cancel", { "value": "cancel", "appearance": "plain" })
		]
	}),
	"Settled": () => actionCallout({
		"label": "Replace the file that's there?",
		"choice": "yes",
		"children": [
			button("Yes", { "value": "yes" })
		]
	}),
	"Its choices given as data": () => Object.assign(actionCallout({ "label": "Let it read your files?" }), {
		"choices": [
			{
				"value": "allow",
				"label": "Allow",
				"hint": "Until it stops",
				"variant": "success"
			},
			{ "value": "deny", "label": "Deny", "appearance": "plain" }
		]
	})
};
