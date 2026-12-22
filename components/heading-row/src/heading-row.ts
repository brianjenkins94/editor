import { component } from "theme/component";
import { headingGrid } from "theme/styles/components";

// What it takes and fires: its custom-elements.json and `headingRow()`'s options are made from this.
export const definition = {
	"tag": "heading-row",
	"description": "A heading or a thing's name, a line under it, and what can be done about it at its end.",
	"attributes": {
		"heading": "The heading, or the thing's name.",
		"level": "The heading's level: 1 a page's, 2 a section's, 3 a card's. With none, it's the name of one thing of many."
	},
	"slots": {
		"": "What's under it, one element, in quiet text: about it, or when it was last used.",
		"actions": "At its end, one element: a button, a choice of what's under it, or a badge."
	},
	"events": {}
} as const;

const SIZES = { "1": "wa-heading-xl", "2": "wa-heading-l", "3": "wa-heading-m" };

export class HeadingRow extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	#heading: HTMLElement | undefined;

	public connectedCallback(): void {
		this.classList.add("wa-align-items-center", headingGrid().className);
		this.#show();
	}

	public attributeChangedCallback(): void {
		if (this.isConnected) {
			this.#show();
		}
	}

	#show(): void {
		const level = this.getAttribute("level") ?? "";
		const size = SIZES[level];
		const heading = document.createElement(size === undefined
			? "strong"
			: "h" + level);

		// (its own, so what's under it is drawn alike wherever it's from: smaller, under one thing of many)
		this.classList.add("wa-color-text-quiet");
		this.classList.toggle("wa-caption-s", size === undefined);
		heading.className = "wa-color-text-normal " + (size ?? "wa-heading-s");
		heading.dataset["heading"] = "";
		heading.textContent = this.getAttribute("heading") ?? "";
		this.#heading?.remove();
		this.#heading = heading;
		this.prepend(heading);
	}
}

if (customElements.get("heading-row") === undefined) {
	customElements.define("heading-row", HeadingRow);
}

// `<heading-row>` from its options and handlers (theme/component).
export const headingRow = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "heading-row": HeadingRow }
}
