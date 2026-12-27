import { component } from "theme/component";
import "theme/components/badge";
import "theme/components/details";
import "theme/components/spinner";
import { openingLine } from "theme/styles/components";

// What it takes and fires: its custom-elements.json and `activityRow()`'s options are made from this.
export const definition = {
	"tag": "activity-row",
	"description": "One thing that happened, or is happening. It opens to the whole of it.",
	"attributes": {
		"label": "What it is.",
		"summary": "More of it, quieter, cut short where there's no room.",
		"status": "How it stands, as a badge at the line's end.",
		"variant": "The badge's variant, as wa-badge's: neutral unless set.",
		"note": "Something small at the line's end, as how long it took.",
		"busy": "It's going: a spinner at the line's end.",
		"open": "Its body shows (reflected)."
	},
	"slots": {
		"end": "An icon button or two at the end of its line. One element given is kept, so what's in it can change.",
		"actions": "Controls under its line, in view whether it's open or not. One element given is kept, so what's in it can change.",
		"": "Its body, which it opens to. One element given is kept, so what's in it can change."
	},
	"events": {}
} as const;

export class ActivityRow extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #details = document.createElement("wa-details");
	readonly #heading = document.createElement("div");
	readonly #after = document.createElement("div");
	readonly #label = document.createElement("span");
	readonly #summary = document.createElement("span");
	readonly #end = document.createElement("div");
	readonly #status = document.createElement("wa-badge");
	readonly #note = document.createElement("span");
	readonly #spinner = document.createElement("wa-spinner");

	public constructor() {
		super();

		const top = document.createElement("div");
		const line = document.createElement("div");

		this.#details.className = openingLine().className;
		this.#details.setAttribute("appearance", "plain");
		this.#details.setAttribute("icon-placement", "start");
		this.#heading.slot = "summary";
		// (cut short, so its end stays in view, and its actions go under it, however narrow this is)
		this.#heading.className = "wa-split wa-flex-wrap wa-gap-2xs wa-text-truncate";
		top.className = "wa-split wa-flex-nowrap wa-gap-s";
		this.#after.className = "wa-cluster wa-flex-nowrap wa-gap-2xs";
		line.className = "wa-caption-s wa-text-truncate";
		this.#label.className = "wa-heading-s wa-text-nowrap";
		this.#end.className = "wa-cluster wa-flex-nowrap wa-gap-2xs";
		this.#status.setAttribute("appearance", "outlined");
		this.#note.className = "wa-caption-s";
		line.append(this.#label, "\u2002", this.#summary);
		this.#after.append(this.#end);
		top.append(line, this.#after);
		this.#heading.append(top);
		this.#details.append(this.#heading);

		// (a body with one of these in it says its own)
		for (const [name, open] of [["wa-show", true], ["wa-hide", false]] as const) {
			this.#details.addEventListener(name, ({ target }) => {
				if (target === this.#details) {
					this.toggleAttribute("open", open);
				}
			});
		}
	}

	// (what it's given moves into the wa-details it's made of, so a framework that renders its children makes it with
	// `activityRow()`)
	public connectedCallback(): void {
		if (this.#details.parentNode !== this) {
			const actions = [...this.querySelectorAll(":scope > [slot=actions]")];

			const ends = [...this.querySelectorAll(":scope > [slot=end]")];

			for (const each of [...actions, ...ends]) {
				// (the line opens on Enter, which on a control in it is that control's)
				each.addEventListener("keydown", (event) => { event.stopPropagation(); });
			}

			this.#after.append(...ends);
			this.#heading.append(...actions);
			this.#details.append(...this.childNodes);
			this.append(this.#details);
		}
	}

	public attributeChangedCallback(): void {
		const status = this.getAttribute("status") ?? "";
		const note = this.getAttribute("note") ?? "";

		this.#label.textContent = this.getAttribute("label") ?? "";
		this.#summary.textContent = this.getAttribute("summary") ?? "";
		this.#status.textContent = status;
		this.#status.setAttribute("variant", this.getAttribute("variant") ?? "neutral");
		this.#note.textContent = note;
		this.#end.replaceChildren(
			...status === "" ? [] : [this.#status],
			...note === "" ? [] : [this.#note],
			...this.hasAttribute("busy") ? [this.#spinner] : []
		);
		this.#details.toggleAttribute("open", this.hasAttribute("open"));
	}
}

if (customElements.get("activity-row") === undefined) {
	customElements.define("activity-row", ActivityRow);
}

// `<activity-row>` from its options (theme/component).
export const activityRow = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "activity-row": ActivityRow }
}
