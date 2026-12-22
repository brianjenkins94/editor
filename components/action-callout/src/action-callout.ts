import { component } from "theme/component";
import "theme/components/button";
import "theme/components/callout";

// What it takes and fires: its custom-elements.json and `actionCallout()`'s options are made from this.
export const definition = {
	"tag": "action-callout",
	"description": "What needs deciding, and the buttons that settle it, once.",
	"attributes": {
		"label": "What needs deciding.",
		"variant": "The callout's variant, as wa-callout's: warning unless set.",
		"choice": "The value of the button that settled it: its buttons are off (reflected). Taken away, it asks again."
	},
	"slots": {
		"": "What else settles it, before its `choices`: a wa-button each, with a value."
	},
	"events": {
		"choose": "It was settled: the event's detail is the button's value. Once, until it asks again."
	}
} as const;

export interface Choice {
	"value": string;
	"label": string;
	// What it does, as its tooltip.
	"hint"?: string;
	// Its look, as wa-button's.
	"variant"?: string;
	"appearance"?: string;
}

export class ActionCallout extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #callout = document.createElement("wa-callout");
	readonly #label = document.createElement("span");
	readonly #actions = document.createElement("div");
	#choices: Choice[] = [];

	public constructor() {
		super();

		const stack = document.createElement("div");

		stack.className = "wa-stack wa-gap-xs";
		stack.append(this.#label, this.#actions);
		this.#actions.className = "wa-cluster wa-gap-2xs wa-align-items-end";
		this.#callout.setAttribute("size", "s");
		this.#callout.append(stack);
		this.#actions.addEventListener("click", ({ target }) => {
			const value = (target as Element).closest("wa-button[value]")?.getAttribute("value") ?? undefined;

			if (value !== undefined && !this.hasAttribute("choice")) {
				this.setAttribute("choice", value);
				this.dispatchEvent(new CustomEvent("choose", { "detail": value }));
			}
		});
	}

	// (the buttons it's given move into its callout, so a framework that renders its children makes it with
	// `actionCallout()`)
	public connectedCallback(): void {
		if (this.#callout.parentNode !== this) {
			this.#actions.prepend(...this.childNodes);
			this.append(this.#callout);
			this.#show();
		}
	}

	public attributeChangedCallback(): void {
		this.#show();
	}

	// A button each.
	public get choices(): Choice[] {
		return this.#choices;
	}

	// (the same ones again are left as they are, so the one that has the focus keeps it)
	public set choices(choices: Choice[]) {
		if (JSON.stringify(choices) === JSON.stringify(this.#choices)) {
			return;
		}

		for (const button of this.#actions.querySelectorAll("[data-choice]")) {
			button.remove();
		}

		this.#choices = choices;
		this.#actions.append(...choices.map(function({ value, label, hint, variant, appearance }) {
			const button = document.createElement("wa-button");

			button.dataset["choice"] = "";
			button.title = hint ?? "";
			button.textContent = label;

			for (const [name, given] of Object.entries({ "size": "s", "value": value, "variant": variant, "appearance": appearance })) {
				if (given !== undefined) {
					button.setAttribute(name, given);
				}
			}

			return button;
		}));
		this.#show();
	}

	#show(): void {
		this.#label.textContent = this.getAttribute("label") ?? "";
		this.#callout.setAttribute("variant", this.getAttribute("variant") ?? "warning");

		for (const button of this.#actions.querySelectorAll("wa-button[value]")) {
			button.toggleAttribute("disabled", this.hasAttribute("choice"));
		}
	}
}

if (customElements.get("action-callout") === undefined) {
	customElements.define("action-callout", ActionCallout);
}

// `<action-callout>` from its options and handlers (theme/component).
export const actionCallout = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "action-callout": ActionCallout }
}
