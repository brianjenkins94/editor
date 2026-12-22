import { component } from "theme/component";
import "theme/components/badge";

// What it takes and fires: its custom-elements.json and `badgeLine()`'s options are made from this.
export const definition = {
	"tag": "badge-line",
	"description": "A badge and what it says that of, on a line that wraps.",
	"attributes": {
		"badge": "What the badge says: how something is, or what kind of thing it is.",
		"variant": "The badge's variant, as wa-badge's: neutral unless set.",
		"text": "What it's said of, all of it, however many lines that takes."
	},
	"slots": {},
	"events": {}
} as const;

export class BadgeLine extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #badge = document.createElement("wa-badge");
	readonly #text = document.createElement("span");

	public constructor() {
		super();
		this.#badge.setAttribute("appearance", "outlined");
	}

	public connectedCallback(): void {
		this.classList.add("wa-flank", "wa-flex-nowrap", "wa-align-items-start", "wa-gap-2xs", "wa-caption-s");

		if (this.#badge.parentNode !== this) {
			this.append(this.#badge, this.#text);
		}
	}

	public attributeChangedCallback(): void {
		this.#badge.textContent = this.getAttribute("badge") ?? "";
		this.#badge.setAttribute("variant", this.getAttribute("variant") ?? "neutral");
		this.#text.textContent = this.getAttribute("text") ?? "";
	}
}

if (customElements.get("badge-line") === undefined) {
	customElements.define("badge-line", BadgeLine);
}

// `<badge-line>` from its options (theme/component).
export const badgeLine = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "badge-line": BadgeLine }
}
