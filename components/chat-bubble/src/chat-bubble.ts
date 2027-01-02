import { component } from "theme/component";
import { bubble } from "theme/styles/components";
import "theme/components/callout";

// What it takes and fires: its custom-elements.json and `chatBubble()`'s options are made from this.
export const definition = {
	"tag": "chat-bubble",
	"description": "What someone said, at the side of whose it is.",
	"attributes": {
		"own": "It's the reader's own: at the line's end, and louder.",
		"look": "outlined, or filled unless set."
	},
	"slots": {
		"": "What's said. In a framework, one element, which it keeps.",
		"reactions": "What others made of it, under it, one element."
	},
	"events": {}
} as const;

export class ChatBubble extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #card = document.createElement("wa-callout");

	public connectedCallback(): void {
		if (this.#card.parentNode !== this) {
			const reactions = this.querySelector(":scope > [slot=reactions]");

			this.#card.append(...[...this.childNodes].filter((child) => child !== reactions));
			this.prepend(this.#card);
		}

		this.classList.add("wa-stack", "wa-gap-3xs", bubble().className);
		this.#show();
	}

	public attributeChangedCallback(): void {
		if (this.isConnected) {
			this.#show();
		}
	}

	#show(): void {
		const own = this.hasAttribute("own");

		this.classList.toggle("wa-align-items-end", own);
		this.classList.toggle("wa-align-items-start", !own);
		this.#card.setAttribute("size", "s");
		this.#card.setAttribute("variant", own
			? "brand"
			: "neutral");
		this.#card.setAttribute("appearance", own
			? "accent"
			: this.getAttribute("look") ?? "filled");
	}
}

if (customElements.get("chat-bubble") === undefined) {
	customElements.define("chat-bubble", ChatBubble);
}

// `<chat-bubble>` from its options (theme/component).
export const chatBubble = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "chat-bubble": ChatBubble }
}
