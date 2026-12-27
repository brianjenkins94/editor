import { component } from "theme/component";
import { popoverWidth, toolbarPanel } from "theme/styles/components";
import "@brianjenkins94/icon-button";
import "theme/components/popover";

// What it takes and fires: its custom-elements.json and `toolbarPopover()`'s options are made from this.
export const definition = {
	"tag": "toolbar-popover",
	"description": "An icon button, or what it's given in its place, and the panel it opens.",
	"attributes": {
		"icon": "The button's icon, from theme/icons.",
		"label": "What the button is: its accessible name, and its tooltip.",
		"heading": "The panel's title.",
		"placement": "Where the panel opens, as wa-popover's: bottom-start unless set.",
		"wide": "The panel is as wide as a list of things needs.",
		"open": "The panel is open (reflected)."
	},
	"slots": {
		"trigger": "What opens it, in place of the icon button.",
		"": "What's in the panel. In a framework, one element, which it keeps."
	},
	"events": {
		"popover-show": "The panel opened.",
		"popover-hide": "The panel closed."
	}
} as const;

let made = 0;

export class ToolbarPopover extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #made: string;
	readonly #button = document.createElement("icon-button");
	readonly #popover = document.createElement("wa-popover");
	readonly #panel = document.createElement("div");
	readonly #heading = document.createElement("span");

	public constructor() {
		super();
		made += 1;
		this.#made = "toolbar-popover-" + String(made);
		this.#heading.className = "wa-heading-s";
		this.#panel.setAttribute("role", "group");
		this.#panel.append(this.#heading);
		this.#popover.append(this.#panel);

		// (its own events only: a select or a popover in the panel fires them too)
		for (const [name, says, open] of [
			["wa-show", "popover-show", true],
			["wa-hide", "popover-hide", false]
		] as const) {
			this.#popover.addEventListener(name, (event) => {
				if (event.target === this.#popover) {
					this.toggleAttribute("open", open);
					this.dispatchEvent(new CustomEvent(says));
				}
			});
		}
	}

	public connectedCallback(): void {
		if (this.#popover.parentNode !== this) {
			const trigger = this.querySelector(":scope > [slot=trigger]") ?? this.#button;

			trigger.remove();
			trigger.id = this.#made;
			this.classList.add("wa-cluster", "wa-gap-0");
			this.#panel.append(...this.childNodes);
			this.#popover.className = popoverWidth().className;
			this.append(trigger, this.#popover);
			this.#popover.setAttribute("for", trigger.id);
		}
	}

	public attributeChangedCallback(): void {
		const heading = this.getAttribute("heading") ?? "";

		this.#button.setAttribute("icon", this.getAttribute("icon") ?? "");
		this.#button.setAttribute("label", this.getAttribute("label") ?? "");
		this.#heading.textContent = heading;
		this.#panel.className = "wa-stack wa-gap-xs " + toolbarPanel({
			"wide": this.hasAttribute("wide")
		}).className;
		this.#panel.setAttribute("aria-label", heading);
		this.#popover.setAttribute("placement", this.getAttribute("placement") ?? "bottom-start");
		this.#popover.toggleAttribute("open", this.hasAttribute("open"));
	}
}

if (customElements.get("toolbar-popover") === undefined) {
	customElements.define("toolbar-popover", ToolbarPopover);
}

// `<toolbar-popover>` from its options and handlers (theme/component).
export const toolbarPopover = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "toolbar-popover": ToolbarPopover }
}
