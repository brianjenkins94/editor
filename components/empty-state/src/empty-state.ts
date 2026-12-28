import { component } from "theme/component";
import "theme/components/avatar";
import "theme/components/icon";

// What it takes and fires: its custom-elements.json and `emptyState()`'s options are made from this.
export const definition = {
	"tag": "empty-state",
	"description": "There's nothing here: what's missing, why, and what can be done about it.",
	"attributes": {
		"heading": "What there's none of.",
		"about": "More about it: what will come here, or where it went.",
		"icon": "The icon over it, by its name in theme/icons: an inbox unless set.",
		"boxed": "A dashed box around it, where the page around it has others."
	},
	"slots": {
		"media": "What's over it in the icon's place, one element: a picture, or the people it's about.",
		"actions": "What can be done about it, under it, one element: a button, a row of them, or a field to look elsewhere with."
	},
	"events": {}
} as const;

export class EmptyState extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #tile = document.createElement("wa-avatar");
	readonly #icon = document.createElement("wa-icon");
	readonly #heading = document.createElement("p");
	readonly #about = document.createElement("p");

	public constructor() {
		super();
		this.#tile.setAttribute("shape", "rounded");
		this.#tile.setAttribute("aria-hidden", "true");
		this.#icon.slot = "icon";
		this.#tile.append(this.#icon);
		this.#heading.className = "wa-heading-m";
		this.#about.className = "wa-caption-m wa-text-balance";
	}

	// (what it says goes before what it's given, which stays its own child, so a framework keeps drawing it)
	public connectedCallback(): void {
		this.classList.add("wa-stack", "wa-align-items-center", "wa-text-center");
		this.#show();
	}

	public attributeChangedCallback(): void {
		if (this.isConnected) {
			this.#show();
		}
	}

	#show(): void {
		const about = this.getAttribute("about") ?? "";
		const media = this.querySelector(":scope > [slot=media]");

		this.#icon.setAttribute("name", this.getAttribute("icon") ?? "inbox");
		this.#heading.textContent = this.getAttribute("heading") ?? "";
		this.#about.textContent = about;
		this.#about.remove();
		this.#tile.remove();
		this.classList.toggle("wa-placeholder", this.hasAttribute("boxed"));
		this.prepend(media ?? this.#tile, this.#heading, ...about === ""
			? []
			: [this.#about]);
	}
}

if (customElements.get("empty-state") === undefined) {
	customElements.define("empty-state", EmptyState);
}

// `<empty-state>` from its options (theme/component).
export const emptyState = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "empty-state": EmptyState }
}
