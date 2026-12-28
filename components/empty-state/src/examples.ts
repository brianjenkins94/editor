import { emptyState } from "./empty-state";
import "theme/components/avatar";
import "theme/components/button";
import "theme/components/icon";
import "theme/components/input";
import "theme/page";

const button = (text: string, set = {}) => Object.assign(document.createElement("wa-button"), { "textContent": text, ...set });

function row(...children: HTMLElement[]) {
	const element = document.createElement("div");

	element.className = "wa-cluster wa-gap-xs wa-justify-content-center";
	element.append(...children);

	return element;
}

const person = (initials: string, label: string) => Object.assign(document.createElement("wa-avatar"), { "initials": initials, "label": label });

export const examples = {
	"Nothing to do about it": () => emptyState({ "heading": "All caught up", "about": "What's been dealt with is under Closed.", "icon": "circle-check" }),
	"Only what's missing": () => emptyState({ "heading": "No results" }),
	"With a button": () => emptyState({
		"heading": "No albums",
		"about": "An album keeps photos that belong together.",
		"actions": [
			button("New album", { "variant": "brand" })
		]
	}),
	"With two buttons": () => emptyState({
		"heading": "No albums",
		"about": "An album keeps photos that belong together.",
		"actions": [
			row(button("New album", { "variant": "brand" }), button("Import some", { "appearance": "outlined" }))
		]
	}),
	"In a box": () => emptyState({
		"heading": "No backups",
		"about": "A backup keeps a copy where you can reach it from anywhere.",
		"icon": "file",
		"boxed": true,
		"actions": [
			button("Back up now", { "appearance": "outlined" })
		]
	}),
	"With people": () => emptyState({
		"heading": "Nobody's here yet",
		"about": "Ask someone to plan the trip with you.",
		"media": [
			row(person("AR", "Ana Reis"), person("TM", "Tom Mora"), person("LF", "Lia Faro"))
		],
		"actions": [
			button("Invite someone", { "variant": "brand" })
		]
	}),
	"With a field": function() {
		const field = document.createElement("wa-input");
		const icon = document.createElement("wa-icon");

		icon.slot = "start";
		icon.setAttribute("name", "search");
		field.className = "wa-visually-hidden-label";
		Object.assign(field, { "type": "search", "label": "Search the albums", "placeholder": "Search the albums" });
		field.append(icon);

		return emptyState({
			"heading": "There's no such page",
			"about": "It may have moved. Look for it by name.",
			"icon": "search",
			"actions": [field]
		});
	}
};
