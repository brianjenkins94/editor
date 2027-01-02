import { chatMessage } from "@brianjenkins94/chat-message";
import { chatLog } from "./chat-log";
import "theme/components/button";
import "theme/page";

function said(at: number) {
	return chatMessage({
		"author": at % 2 === 0
			? "You"
			: "Ana Reis",
		"own": at % 2 === 0,
		"children": [`Stop ${String(at + 1)} is a good place for lunch.`]
	});
}

export const examples = {
	"A long one": function() {
		const stack = document.createElement("div");
		const log = chatLog({
			"label": "The trip",
			"children": Array.from({ "length": 12 }, (_, at) => said(at))
		});
		const more = Object.assign(document.createElement("wa-button"), { "appearance": "outlined", "size": "s", "textContent": "Say more" });
		let count = 12;

		stack.className = "wa-stack wa-align-items-stretch";
		more.addEventListener("click", function() {
			log.append(said(count));
			count += 1;
		});
		// eslint-disable-next-line webawesome/no-inline-styles -- a room for it to fill, as a page's own would be
		log.style.height = "20rem";
		stack.append(log, more);

		return stack;
	}
};
