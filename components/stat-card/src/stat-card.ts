import { component } from "theme/component";
import "theme/components/card";

// What it takes and fires: its custom-elements.json and `statCard()`'s options are made from this.
export const definition = {
	"tag": "stat-card",
	"description": "A number and what it counts.",
	"attributes": {
		"label": "What it counts.",
		"value": "How many: with none, it isn't known yet.",
		"href": "Where what it counts is."
	},
	"slots": {},
	"events": {}
} as const;

export class StatCard extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #link = document.createElement("a");
	readonly #label = document.createElement("span");
	readonly #value = document.createElement("strong");

	public constructor() {
		super();

		const card = document.createElement("wa-card");
		const stack = document.createElement("div");

		this.#link.className = "wa-link-plain";
		this.#label.className = "wa-caption-m";
		this.#value.className = "wa-heading-2xl";
		stack.className = "wa-stack wa-gap-2xs";
		stack.append(this.#label, this.#value);
		card.append(stack);
		this.#link.append(card);
	}

	public connectedCallback(): void {
		if (this.#link.parentNode !== this) {
			this.append(this.#link);
		}
	}

	public attributeChangedCallback(): void {
		const href = this.getAttribute("href");

		this.#label.textContent = this.getAttribute("label") ?? "";
		this.#value.textContent = this.getAttribute("value") ?? "…";

		// (without one, it's no link: nothing to focus or follow)
		if (href === null) {
			this.#link.removeAttribute("href");
		} else {
			this.#link.href = href;
		}
	}
}

if (customElements.get("stat-card") === undefined) {
	customElements.define("stat-card", StatCard);
}

// `<stat-card>` from its options and handlers (theme/component).
export const statCard = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "stat-card": StatCard }
}
