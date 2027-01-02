import { component } from "theme/component";
import { slight } from "theme/styles/components";
import "@brianjenkins94/chat-bubble";
import "theme/components/avatar";
import "theme/components/spinner";

// What it takes and fires: its custom-elements.json and `chatMessage()`'s options are made from this.
export const definition = {
	"tag": "chat-message",
	"description": "A turn in a conversation: who, what they said, and how it stands.",
	"attributes": {
		"author": "Who said it.",
		"initials": "Their initials, or a letter or two that stand for them, beside it.",
		"when": "When, beside who.",
		"own": "It's the reader's own.",
		"plain": "What's said is on the page itself, with no bubble, for long answers.",
		"note": "How it stands, small, under it: Delivered.",
		"busy": "More is on its way."
	},
	"slots": {
		"": "What was said. A chat-bubble, a file-attachment or a step-trace in it stands on its own, and the rest goes in a bubble.",
		"actions": "What can be done about it, under it, one element."
	},
	"events": {}
} as const;

const ALONE = "chat-bubble, file-attachment, step-trace, marker-line";

export class ChatMessage extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #avatar = document.createElement("wa-avatar");
	readonly #said = document.createElement("div");
	readonly #head = document.createElement("div");
	readonly #foot = document.createElement("div");
	readonly #spinner = document.createElement("wa-spinner");
	#actions: Element | undefined;

	public connectedCallback(): void {
		if (this.#said.parentNode !== this) {
			this.#actions = this.querySelector(":scope > [slot=actions]") ?? undefined;
			this.#take([...this.childNodes].filter((child) => child !== this.#actions));
			this.append(this.#said);
		}

		this.setAttribute("role", "article");
		this.#head.className = "wa-caption-s";
		this.#foot.className = "wa-cluster wa-gap-xs wa-caption-s";
		this.#show();
	}

	public attributeChangedCallback(): void {
		if (this.isConnected) {
			this.#show();
		}
	}

	// (words and what's beside them in one bubble, until something that stands on its own)
	#take(given: ChildNode[]): void {
		let bubble: HTMLElement | undefined;

		for (const child of given) {
			if (child instanceof Element && (child.matches(ALONE) || this.hasAttribute("plain"))) {
				bubble = undefined;
				this.#said.append(child);
			} else if (this.hasAttribute("plain")) {
				this.#said.append(child);
			} else if (child.textContent.trim() !== "" || bubble !== undefined) {
				if (bubble === undefined) {
					bubble = document.createElement("chat-bubble");
					this.#said.append(bubble);
				}

				bubble.append(child);
			}
		}
	}

	#show(): void {
		const own = this.hasAttribute("own");
		const author = this.getAttribute("author") ?? "";
		const initials = this.getAttribute("initials");
		const note = this.getAttribute("note") ?? "";

		this.className = initials === null
			? "wa-stack"
			: `wa-flank${own
				? ":end"
				: ""} wa-flex-nowrap wa-align-items-start wa-gap-s`;
		this.#said.className = "wa-stack wa-gap-2xs";
		this.classList.add(slight().className);
		this.#head.classList.toggle("wa-text-end", own);
		this.#foot.classList.toggle("wa-justify-content-end", own);
		this.setAttribute("aria-label", author);
		this.setAttribute("aria-busy", String(this.hasAttribute("busy")));

		if (initials === null) {
			this.#avatar.remove();
		} else {
			this.#avatar.initials = initials;
			this.#avatar.label = author;
			this.insertBefore(this.#avatar, own
				? null
				: this.#said);
		}

		for (const bubble of this.#said.querySelectorAll(":scope > chat-bubble")) {
			bubble.toggleAttribute("own", own);
		}

		this.#head.textContent = [author, this.getAttribute("when") ?? ""].filter((part) => part !== "").join(" · ");
		this.#foot.replaceChildren(...this.hasAttribute("busy")
			? [this.#spinner]
			: [], ...note === ""
			? []
			: [note], ...this.#actions === undefined
			? []
			: [this.#actions]);

		if (this.#head.textContent === "") {
			this.#head.remove();
		} else {
			this.#said.prepend(this.#head);
		}

		if (this.#foot.childNodes.length === 0) {
			this.#foot.remove();
		} else {
			this.#said.append(this.#foot);
		}
	}
}

if (customElements.get("chat-message") === undefined) {
	customElements.define("chat-message", ChatMessage);
}

// `<chat-message>` from its options (theme/component).
export const chatMessage = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "chat-message": ChatMessage }
}
