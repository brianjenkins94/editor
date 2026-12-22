import { component } from "theme/component";
import "theme/components/button";
import "theme/components/icon";
// Its icons, so it draws them on any page: they become the page's default library (theme/icons).
import "theme/icons";

/** What it takes and fires: its custom-elements.json and `iconButton()`'s options are made from this. */
export const definition = {
	"tag": "icon-button",
	"description": "A small plain button that's only an icon. Its label is its tooltip, even while it's disabled.",
	"attributes": {
		"icon": "The icon's name, from theme/icons.",
		"label": "What it does: its accessible name, and its tooltip.",
		"pressed": "A toggle that's on: shown filled.",
		"disabled": "Can't be clicked. Its tooltip still shows.",
		"loading": "Busy: a spinner in place of its icon, and it can't be clicked.",
		"pill": "Rounded ends.",
		"variant": "Its color, as wa-button's: neutral unless set."
	},
	"slots": {},
	"events": {}
} as const;

export class IconButton extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #button = document.createElement("wa-button");
	readonly #icon = document.createElement("wa-icon");

	public constructor() {
		super();
		this.#button.setAttribute("appearance", "plain");
		this.#button.setAttribute("size", "s");
		// A size larger than the button's text, as an icon beside a line of code is.
		this.#icon.className = "wa-font-size-l";
		this.#button.append(this.#icon);

		// A disabled button takes no pointer, so a click on it lands here: one that can't be clicked doesn't reach a
		// listener added after this one.
		this.addEventListener("click", (event) => {
			if (this.hasAttribute("disabled") || this.hasAttribute("loading")) {
				event.stopImmediatePropagation();
			}
		});
	}

	public connectedCallback(): void {
		if (this.#button.parentNode !== this) {
			this.append(this.#button);
		}
	}

	// The tooltip is this element's title, not the button's: a disabled button takes no pointer, so its own never shows.
	public attributeChangedCallback(): void {
		const label = this.getAttribute("label") ?? "";

		this.title = label;
		this.#icon.setAttribute("name", this.getAttribute("icon") ?? "");
		this.#icon.setAttribute("label", label);
		this.#button.setAttribute("appearance", this.hasAttribute("pressed")
			? "filled"
			: "plain");

		this.#button.setAttribute("variant", this.getAttribute("variant") ?? "neutral");

		for (const name of ["disabled", "loading", "pill"]) {
			this.#button.toggleAttribute(name, this.hasAttribute(name));
		}
	}
}

if (customElements.get("icon-button") === undefined) {
	customElements.define("icon-button", IconButton);
}

/** `<icon-button>` from its options and handlers (theme/component). */
export const iconButton = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "icon-button": IconButton }
}
