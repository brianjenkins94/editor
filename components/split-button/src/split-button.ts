import { component } from "theme/component";
import "theme/components/button";
import "theme/components/button-group";
import "theme/components/dropdown";
import "theme/components/dropdown-item";

// What it takes and fires: its custom-elements.json and `splitButton()`'s options are made from this.
export const definition = {
	"tag": "split-button",
	"description": "A button, and beside it a menu of the other ways it can go.",
	"attributes": {
		"label": "What the button says.",
		"hint": "What it does, as its tooltip: its label unless set.",
		"more": "What the menu is of, for who can't see it: \"More ways to\" and the label unless set.",
		"disabled": "It's shown, but can't be clicked, nor its menu opened.",
		"loading": "What was chosen is being done: the button says so, and neither can be clicked."
	},
	"slots": {},
	"events": {
		"choose": "It was clicked, or a way in its menu was: the event's detail is the way's place in `ways`, or -1 for the button's own."
	}
} as const;

export interface Way {
	"label": string;
	"hint"?: string;
	"disabled"?: boolean;
}

export class SplitButton extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #group = document.createElement("wa-button-group");
	readonly #main = document.createElement("wa-button");
	readonly #menu = document.createElement("wa-dropdown");
	readonly #opener = document.createElement("wa-button");
	readonly #says = document.createElement("span");
	#ways: Way[] = [];

	public constructor() {
		super();

		this.#main.setAttribute("size", "s");
		this.#main.addEventListener("click", () => {
			this.#choose(-1);
		});
		this.#says.className = "wa-visually-hidden";
		this.#opener.setAttribute("size", "s");
		this.#opener.setAttribute("slot", "trigger");
		this.#opener.toggleAttribute("with-caret", true);
		this.#opener.append(this.#says);
		this.#menu.setAttribute("size", "s");
		this.#menu.setAttribute("placement", "bottom-start");
		this.#menu.append(this.#opener);
		this.#menu.addEventListener("wa-select", (event) => {
			event.stopPropagation();
			this.#choose(Number((event as CustomEvent<{ "item": { "value": string } }>).detail.item.value));
		});
		this.#group.append(this.#main);
	}

	public connectedCallback(): void {
		if (this.#group.parentNode !== this) {
			this.append(this.#group);
		}

		this.#show();
	}

	public attributeChangedCallback(): void {
		this.#show();
	}

	public get ways(): Way[] {
		return this.#ways;
	}

	public set ways(ways: Way[]) {
		this.#ways = ways;
		this.#menu.replaceChildren(this.#opener, ...ways.map(function(way, index) {
			const item = document.createElement("wa-dropdown-item");

			item.setAttribute("value", String(index));
			item.toggleAttribute("disabled", way.disabled === true);
			item.title = way.hint ?? way.label;
			item.textContent = way.label;

			return item;
		}));

		if (ways.length === 0) {
			this.#menu.remove();
		} else {
			this.#group.append(this.#menu);
		}
	}

	#choose(way: number): void {
		if (!this.hasAttribute("disabled") && !this.hasAttribute("loading")) {
			this.dispatchEvent(new CustomEvent("choose", { "detail": way }));
		}
	}

	#show(): void {
		const label = this.getAttribute("label") ?? "";
		const more = this.getAttribute("more") ?? `More ways to ${label}`;
		const loading = this.hasAttribute("loading");

		this.#group.setAttribute("label", label);
		this.#main.textContent = label;
		this.#main.title = this.getAttribute("hint") ?? label;
		this.#main.toggleAttribute("loading", loading);
		this.#main.toggleAttribute("disabled", this.hasAttribute("disabled"));
		this.#opener.title = more;
		this.#opener.toggleAttribute("disabled", loading || this.hasAttribute("disabled"));
		this.#says.textContent = more;
	}
}

if (customElements.get("split-button") === undefined) {
	customElements.define("split-button", SplitButton);
}

// `<split-button>` from its options and handlers (theme/component).
export const splitButton = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "split-button": SplitButton }
}
