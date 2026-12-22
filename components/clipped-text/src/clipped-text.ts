import { component } from "theme/component";
import "theme/components/button";

// What it takes and fires: its custom-elements.json and `clippedText()`'s options are made from this.
export const definition = {
	"tag": "clipped-text",
	"description": "Long text as it is, its first lines until it's opened.",
	"attributes": {
		"text": "The text, shown as it is, its line breaks its own.",
		"label": "What the text is, above it.",
		"lines": "How many of its lines show until it's opened: 20 unless set."
	},
	"slots": {},
	"events": {}
} as const;

const LINES = 20;

export class ClippedText extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #label = document.createElement("span");
	readonly #text = document.createElement("pre");
	readonly #more = document.createElement("wa-button");
	#whole = false;

	public constructor() {
		super();
		this.#label.className = "wa-caption-s";
		this.#text.className = "wa-text-wrap-pretty";
		this.#more.setAttribute("size", "s");
		this.#more.setAttribute("appearance", "plain");
		this.#more.addEventListener("click", () => {
			this.#whole = !this.#whole;
			this.#show();
		});
	}

	public connectedCallback(): void {
		// (not in the constructor: one made by createElement may set no attributes there)
		this.classList.add("wa-stack", "wa-gap-3xs", "wa-align-items-start");
		this.#show();
	}

	public attributeChangedCallback(): void {
		if (this.isConnected) {
			this.#show();
		}
	}

	#show(): void {
		const label = this.getAttribute("label") ?? "";
		const text = this.getAttribute("text") ?? "";
		const most = Number(this.getAttribute("lines") ?? LINES);
		const lines = text.split("\n");
		// (one line more is shown rather than hidden behind a button as tall)
		const clips = lines.length > most + 1;

		this.#label.textContent = label;
		this.#text.textContent = clips && !this.#whole
			? lines.slice(0, most).join("\n")
			: text;
		this.#more.textContent = this.#whole
			? "Show less"
			: `Show all ${String(lines.length)} lines`;
		this.replaceChildren(...label === "" ? [] : [this.#label], this.#text, ...clips ? [this.#more] : []);
	}
}

if (customElements.get("clipped-text") === undefined) {
	customElements.define("clipped-text", ClippedText);
}

// `<clipped-text>` from its options (theme/component).
export const clippedText = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "clipped-text": ClippedText }
}
