import { component } from "theme/component";
import { variantText } from "theme/styles/components";

// What it takes and fires: its custom-elements.json and `statusLine()`'s options are made from this.
export const definition = {
	"tag": "status-line",
	"description": "How something went, in a line.",
	"attributes": {
		"text": "What it says. With none, it takes no room.",
		"variant": "How it went: danger or success; quiet text unless set."
	},
	"slots": {},
	"events": {}
} as const;

const VARIANTS = ["danger", "success"];

export class StatusLine extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	public connectedCallback(): void {
		this.classList.add("wa-caption-2xs");
		this.#show();
	}

	public attributeChangedCallback(): void {
		if (this.isConnected) {
			this.#show();
		}
	}

	#show(): void {
		const text = this.getAttribute("text") ?? "";
		const variant = this.getAttribute("variant");

		for (const each of VARIANTS) {
			this.classList.toggle("wa-" + each, variant === each);
		}

		this.classList.toggle(variantText().className, VARIANTS.includes(variant));
		this.setAttribute("role", variant === "danger"
			? "alert"
			: "status");
		this.hidden = text === "";
		this.textContent = text;
	}
}

if (customElements.get("status-line") === undefined) {
	customElements.define("status-line", StatusLine);
}

// `<status-line>` from its options (theme/component).
export const statusLine = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "status-line": StatusLine }
}
