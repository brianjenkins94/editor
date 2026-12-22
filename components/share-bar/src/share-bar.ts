import { component } from "theme/component";
import { shareBar as bar } from "theme/styles/components";

// What it takes and fires: its custom-elements.json and `shareBar()`'s options are made from this.
export const definition = {
	"tag": "share-bar",
	"description": "What a whole is made of, each part as long as its share.",
	"attributes": {
		"label": "What the whole is, for who can't see it."
	},
	"slots": {},
	"events": {}
} as const;

export interface Share {
	"label": string;
	"amount": number;
	// Its color, as wa-button's variants: neutral unless set.
	"variant"?: "brand" | "danger" | "neutral" | "success" | "warning";
	"loud"?: boolean;
}

function drawn<Tag extends keyof SVGElementTagNameMap>(tag: Tag, attributes: Record<string, number | string>): SVGElementTagNameMap[Tag] {
	const element = document.createElementNS("http://www.w3.org/2000/svg", tag);

	for (const [name, value] of Object.entries(attributes)) {
		element.setAttribute(name, String(value));
	}

	return element;
}

export class ShareBar extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	#shares: Share[] = [];

	public connectedCallback(): void {
		this.classList.add(bar().className);
		this.#draw();
	}

	public attributeChangedCallback(): void {
		this.#draw();
	}

	public get shares(): Share[] {
		return this.#shares;
	}

	public set shares(shares: Share[]) {
		this.#shares = shares;
		this.#draw();
	}

	#draw(): void {
		if (!this.isConnected) {
			return;
		}

		const whole = this.#shares.reduce((sum, { amount }) => sum + amount, 0);
		const says = this.#shares.map(({ label, amount }) => `${label}: ${String(amount)}`);
		const svg = drawn("svg", {
			"viewBox": `0 0 ${String(Math.max(1, whole))} 1`,
			"preserveAspectRatio": "none",
			"role": "img",
			"aria-label": [this.getAttribute("label") ?? "", says.join(", ")].filter((part) => part !== "").join(". ")
		});
		let from = 0;

		for (const [index, { amount, variant = "neutral", loud = false }] of this.#shares.entries()) {
			const part = drawn("rect", { "class": `wa-${variant}`, "x": from, "width": amount, "height": 1 });
			const title = drawn("title", {});

			title.textContent = says[index];
			part.toggleAttribute("data-loud", loud);
			part.append(title);
			svg.append(part);
			from += amount;
		}

		this.replaceChildren(svg);
	}
}

if (customElements.get("share-bar") === undefined) {
	customElements.define("share-bar", ShareBar);
}

// `<share-bar>` from its options (theme/component).
export const shareBar = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "share-bar": ShareBar }
}
