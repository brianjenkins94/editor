import { component } from "theme/component";
import { paneGrid } from "theme/styles/components";

// What it takes and fires: its custom-elements.json and `titledPane()`'s options are made from this.
export const definition = {
	"tag": "titled-pane",
	"description": "A title's line, a body that scrolls, and a footer that stays.",
	"attributes": {
		"heading": "Its title, cut short where there's no room.",
		"note": "Quiet text after it: a count, or a few words.",
		"padded": "Room around its body, as its title and footer have: for text, not rows that reach its edges."
	},
	"slots": {
		"start": "What's before its title, one element.",
		"actions": "Its controls, at its title's end, one element.",
		"": "Its body, one element, which scrolls.",
		"footer": "What stays under its body, one element."
	},
	"events": {}
} as const;

export class TitledPane extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #title = document.createElement("div");
	readonly #heading = document.createElement("span");
	readonly #note = document.createElement("span");

	public constructor() {
		super();
		this.#title.dataset["title"] = "";
		this.#title.className = "wa-cluster wa-flex-nowrap wa-gap-xs wa-font-size-s";
		this.#heading.className = "wa-heading-s wa-text-truncate";
		this.#note.className = "wa-color-text-quiet wa-text-nowrap";
		this.#title.append(this.#heading, this.#note);
	}

	public connectedCallback(): void {
		this.classList.add(paneGrid().className);

		if (this.#title.parentNode !== this) {
			this.append(this.#title);
		}
	}

	public attributeChangedCallback(): void {
		this.#heading.textContent = this.getAttribute("heading") ?? "";
		this.#heading.title = this.#heading.textContent;
		this.#note.textContent = this.getAttribute("note") ?? "";
	}
}

if (customElements.get("titled-pane") === undefined) {
	customElements.define("titled-pane", TitledPane);
}

// `<titled-pane>` from its options and handlers (theme/component).
export const titledPane = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "titled-pane": TitledPane }
}
