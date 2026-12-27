import { component } from "theme/component";
import { activityWidth } from "theme/styles/components";
import "theme/components/badge";
import "theme/components/button";
import "theme/components/icon";
import "theme/components/progress-bar";
import "theme/components/spinner";
import "theme/icons";

// What it takes and fires: its custom-elements.json and `activityLine()`'s options are made from this.
export const definition = {
	"tag": "activity-line",
	"description": "What's going on, in one line that keeps its width whatever it says. It's a button, for what opens the whole of it.",
	"attributes": {
		"text": "What's going on, or what did last: cut short where there's no room.",
		"icon": "How the last went, from theme/icons, in place of the spinner.",
		"busy": "It's going: a spinner before it.",
		"progress": "How far along it is, from 0 to 100: a bar under it.",
		"note": "Something small at its end, as how many more there are.",
		"wanted": "What waits on whoever's looking, as a badge at its end."
	},
	"slots": {},
	"events": {}
} as const;

export class ActivityLine extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #button = document.createElement("wa-button");
	readonly #spinner = document.createElement("wa-spinner");
	readonly #icon = document.createElement("wa-icon");
	// (a block, so it's cut short where its end begins)
	readonly #text = document.createElement("div");
	readonly #note = document.createElement("span");
	readonly #wanted = document.createElement("wa-badge");
	readonly #bar = document.createElement("wa-progress-bar");

	public constructor() {
		super();

		const end = document.createElement("span");

		this.#button.setAttribute("appearance", "filled");
		this.#button.setAttribute("size", "s");
		this.#spinner.slot = "start";
		this.#icon.slot = "start";
		this.#text.className = "wa-text-truncate";
		end.slot = "end";
		end.className = "wa-cluster wa-flex-nowrap wa-gap-2xs";
		this.#note.className = "wa-caption-s wa-text-nowrap";
		this.#wanted.setAttribute("variant", "warning");
		end.append(this.#note, this.#wanted);
		this.#button.append(this.#text, end);
	}

	public connectedCallback(): void {
		if (this.#button.parentNode !== this) {
			this.classList.add("wa-stack", "wa-gap-0", activityWidth().className);
			this.append(this.#button, this.#bar);
		}
	}

	public attributeChangedCallback(): void {
		const text = this.getAttribute("text") ?? "";
		const wanted = this.getAttribute("wanted") ?? "";
		const icon = this.getAttribute("icon") ?? "";

		this.#text.textContent = text;
		this.#button.title = text;
		this.#note.textContent = this.getAttribute("note") ?? "";
		this.#wanted.textContent = wanted;
		this.#wanted.hidden = wanted === "";
		this.#icon.setAttribute("name", icon);

		if (this.hasAttribute("busy")) {
			this.#icon.remove();
			this.#button.prepend(this.#spinner);
		} else {
			this.#spinner.remove();

			if (icon === "") {
				this.#icon.remove();
			} else {
				this.#button.prepend(this.#icon);
			}
		}

		this.#bar.setAttribute("value", this.getAttribute("progress") ?? "0");
		this.#bar.setAttribute("label", text);
	}
}

if (customElements.get("activity-line") === undefined) {
	customElements.define("activity-line", ActivityLine);
}

// `<activity-line>` from its options (theme/component).
export const activityLine = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "activity-line": ActivityLine }
}
