import { titledPane } from "./titled-pane";
import "theme/components/button";
import "theme/components/card";
import "theme/page";

const button = (text: string, set = {}) => Object.assign(document.createElement("wa-button"), { "size": "s", "textContent": text, ...set });

function thingsTo(count: number) {
	const list = document.createElement("ol");

	list.append(...Array.from({ "length": count }, (_, at) => Object.assign(document.createElement("li"), { "textContent": "Thing " + String(at + 1) })));

	return list;
}

// (a pane is as tall as its place)
function placed(pane: Element) {
	const card = document.createElement("wa-card");
	const frame = document.createElement("div");

	frame.className = "wa-frame:landscape";
	frame.append(pane);
	card.append(frame);

	return card;
}

export const examples = {
	"More than fits": () => placed(titledPane({
		"heading": "Things to do",
		"note": 60,
		"actions": [
			button("Add", { "appearance": "plain" })
		],
		"children": [
			thingsTo(60)
		],
		"footer": [
			button("Do them all")
		]
	})),
	"Only a title and a body": () => placed(titledPane({
		"heading": "Things done",
		"children": [
			thingsTo(2)
		]
	}))
};
