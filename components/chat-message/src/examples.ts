import { chatBubble } from "@brianjenkins94/chat-bubble";
import { chatMessage } from "./chat-message";
import "theme/components/button";
import "theme/page";

function stack(...items: HTMLElement[]) {
	const element = document.createElement("div");

	element.className = "wa-stack wa-gap-m";
	element.append(...items);

	return element;
}

export const examples = {
	"Two people": () => stack(
		chatMessage({
			"author": "You",
			"initials": "TM",
			"own": true,
			"when": "9:12",
			"note": "Read",
			"children": ["Is the 9:40 full?"]
		}),
		chatMessage({
			"author": "Ana Reis",
			"initials": "AR",
			"when": "9:13",
			"children": [
				chatBubble({
					"children": ["It is."]
				}),
				chatBubble({
					"children": ["The 10:39 has two seats, side by side."]
				})
			]
		})
	),
	"More on its way": () => chatMessage({
		"author": "Ana Reis",
		"initials": "AR",
		"busy": true,
		"children": ["Let me look"]
	}),
	"A long answer, with no bubble": () => chatMessage({
		"author": "The guide",
		"plain": true,
		"children": [
			Object.assign(document.createElement("p"), { "textContent": "Start at the river and walk up. The streets are steep, so take the tram the first time and your feet the second, when you know what you want to see again." })
		],
		"actions": [
			Object.assign(document.createElement("wa-button"), { "appearance": "plain", "size": "s", "textContent": "Copy" })
		]
	})
};
