import { component } from "theme/component";

// What it takes and fires: its custom-elements.json and `detailList()`'s options are made from this.
export const definition = {
	"tag": "detail-list",
	"description": "What's known about one thing: each detail under its name.",
	"attributes": {
		"label": "What the details are of, for who can't see it."
	},
	"slots": {
		"": "The details, an element each, whose `data-label` is its name."
	},
	"events": {}
} as const;

export class DetailList extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #watch = new MutationObserver(() => { this.#name(); });

	public connectedCallback(): void {
		this.classList.add("wa-cluster", "wa-gap-l", "wa-align-items-start");
		this.setAttribute("role", "list");
		this.#watch.observe(this, {
			"attributeFilter": ["data-label"],
			"childList": true,
			"subtree": true
		});
		this.attributeChangedCallback();
		this.#name();
	}

	public disconnectedCallback(): void {
		this.#watch.disconnect();
	}

	public attributeChangedCallback(): void {
		if (this.isConnected) {
			this.setAttribute("aria-label", this.getAttribute("label") ?? "");
		}
	}

	// (each name goes in its detail, before what's there, which stays a framework's to draw)
	#name(): void {
		for (const detail of this.querySelectorAll<HTMLElement>(":scope > *")) {
			const label = detail.dataset["label"] ?? "";
			let name = detail.querySelector(":scope > [data-name]");

			if (name === null) {
				name = document.createElement("div");
				name.className = "wa-caption-s";
				name.setAttribute("data-name", "");
				detail.setAttribute("role", "listitem");
				detail.prepend(name);
			}

			if (name.textContent !== label) {
				name.textContent = label;
			}
		}
	}
}

if (customElements.get("detail-list") === undefined) {
	customElements.define("detail-list", DetailList);
}

// `<detail-list>` from its options (theme/component).
export const detailList = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "detail-list": DetailList }
}
