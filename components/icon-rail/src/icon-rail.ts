import { component } from "theme/component";
import "@brianjenkins94/icon-button";

// What it takes and fires: its custom-elements.json and `iconRail()`'s options are made from this.
export const definition = {
	"tag": "icon-rail",
	"description": "What a collapsed pane leaves: an icon for each thing it could show, its name under it.",
	"attributes": {},
	"slots": {},
	"events": {
		"choose": "One was clicked: the event's detail is its id."
	}
} as const;

export interface RailItem {
	"id": string;
	"icon": string;
	"label": string;
	// What a click does, as its tooltip: its label unless set.
	"hint"?: string;
}

export class IconRail extends HTMLElement {
	#items: RailItem[] = [];

	public connectedCallback(): void {
		this.classList.add("wa-stack", "wa-gap-m", "wa-align-items-center");
	}

	public get items(): RailItem[] {
		return this.#items;
	}

	// (the same ones again are left as they are, so the one that has the focus keeps it)
	public set items(items: RailItem[]) {
		if (JSON.stringify(items) === JSON.stringify(this.#items)) {
			return;
		}

		this.#items = items;
		this.replaceChildren(...items.map(({ id, icon, label, hint }) => {
			const item = document.createElement("span");
			const button = document.createElement("icon-button");
			const name = document.createElement("span");

			item.className = "wa-stack wa-gap-3xs wa-align-items-center";
			button.setAttribute("icon", icon);
			button.setAttribute("label", hint ?? label);
			button.toggleAttribute("pill", true);
			button.addEventListener("click", () => {
				this.dispatchEvent(new CustomEvent("choose", { "detail": id }));
			});
			name.className = "wa-caption-3xs wa-text-center";
			name.textContent = label;
			item.append(button, name);

			return item;
		}));
	}
}

if (customElements.get("icon-rail") === undefined) {
	customElements.define("icon-rail", IconRail);
}

// `<icon-rail>` from its options and handlers (theme/component).
export const iconRail = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "icon-rail": IconRail }
}
