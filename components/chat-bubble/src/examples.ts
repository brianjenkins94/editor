import { chatBubble } from "./chat-bubble";
import "theme/components/tag";
import "theme/page";

function stack(...items: HTMLElement[]) {
	const element = document.createElement("div");

	element.className = "wa-stack wa-gap-xs";
	element.append(...items);

	return element;
}

function reactions(...signs: string[]) {
	const row = document.createElement("div");

	row.className = "wa-cluster wa-gap-3xs";
	row.append(...signs.map((sign) => Object.assign(document.createElement("wa-tag"), { "size": "s", "pill": true, "textContent": sign })));

	return row;
}

export const examples = {
	"Each side": () => stack(
		chatBubble({
			"own": true,
			"children": ["Is the 9:40 full?"]
		}),
		chatBubble({
			"children": ["It is. The 10:39 has two seats, side by side, and gets in at 13:35."]
		}),
		chatBubble({
			"own": true,
			"children": ["That one, then."]
		})
	),
	"Outlined": () => chatBubble({
		"look": "outlined",
		"children": ["Your seats are kept for ten minutes."]
	}),
	"With what others made of it": () => chatBubble({
		"children": ["Booked: car 4, seats 21 and 22."],
		"reactions": [
			reactions("👍 2", "🎉")
		]
	})
};
