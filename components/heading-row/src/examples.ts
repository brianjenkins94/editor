import { headingRow } from "./heading-row";
import "theme/components/badge";
import "theme/components/button";
import "theme/components/option";
import "theme/components/select";
import "theme/page";

const button = (text: string, set = {}) => Object.assign(document.createElement("wa-button"), { "size": "s", "textContent": text, ...set });

const paragraph = (text: string) => Object.assign(document.createElement("p"), { "textContent": text });
const line = (text: string) => Object.assign(document.createElement("span"), { "textContent": text });

function daysSelect() {
	const select = document.createElement("wa-select");

	select.setAttribute("aria-label", "Window");
	select.append(...["7", "30"].map((days) => Object.assign(document.createElement("wa-option"), { "value": days, "textContent": "Last " + days + " days" })));
	select.setAttribute("value", "7");

	return select;
}

export const examples = {
	"A page's": () => headingRow({
		"heading": "Errors in the last 7 days",
		"level": 1,
		"children": [
			paragraph("Each one that nobody caught, most recently seen first.")
		],
		"actions": [
			daysSelect()
		]
	}),
	"A section's": () => headingRow({
		"heading": "Alerts",
		"level": 2,
		"actions": [
			button("Send a test alert")
		]
	}),
	"A card's, with nothing at its end": () => headingRow({ "heading": "Sessions", "level": 3 }),
	"One thing of many": () => headingRow({
		"heading": "Firefox on Linux",
		"children": [
			line("last used an hour ago")
		],
		"actions": [
			button("Sign out", { "appearance": "plain" })
		]
	}),
	"One thing of many, and how it is": () => headingRow({
		"heading": "Sign-in by email",
		"children": [
			line("No codes are sent.")
		],
		"actions": [
			Object.assign(document.createElement("wa-badge"), { "variant": "warning", "textContent": "paused" })
		]
	})
};
