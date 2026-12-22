import { component } from "theme/component";
import { valueRow as row } from "theme/styles/components";

// What it takes and fires: its custom-elements.json and `valueRow()`'s options are made from this.
export const definition = {
	"tag": "value-row",
	"description": "A line's values, a column each, in the code's type, and what can be done about them at the end.",
	"attributes": {
		"label": "What the values are of, before them.",
		"lit": "The column that's lit, counted from 0: rows under one another light theirs together, from `column`.",
		"open": "Each value is whole, wrapped in its column, not cut short."
	},
	"slots": {
		"": "What's at its end, like a field to type a value in.",
		"actions": "What can be done about it, at its end: on its hover, its focus or while it's open."
	},
	"events": {
		"pick": "A value that can be clicked was: the event's detail is its `part` (lead, value or cells) and its `index` there.",
		"column": "The pointer is over another column: the event's detail is which, or null once it's over none."
	}
} as const;

export interface Value {
	"text": string;
	"kind"?: string;
	"hint"?: string;
	"picks"?: boolean;
	"picked"?: boolean;
}

export interface Pick {
	"part": "cells" | "lead" | "value";
	"index": number;
}

const KINDS = { "branch": "wa-color-text-quiet", "set": "wa-font-weight-bold", "skip": "wa-color-text-quiet" };

export class ValueRow extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	#own: HTMLElement[] = [];
	#lead: Value[] = [];
	#value: Value | undefined;
	#cells: Value[] = [];
	#widths: { "label"?: number; "cells"?: number[] } = {};

	public connectedCallback(): void {
		this.classList.add(row().className, "wa-cluster", "wa-flex-nowrap", "wa-gap-0", "wa-align-items-start");
		this.#draw();
	}

	public attributeChangedCallback(name: string): void {
		if (name === "label") {
			this.#draw();
		} else if (name === "lit") {
			this.#light();
		}
	}

	// Before its label: a picker, like ‹ 2/5 ›.
	public get lead(): Value[] {
		return this.#lead;
	}

	public set lead(lead: Value[]) {
		this.#lead = lead;
		this.#draw();
	}

	// The line's own value, as wide as there's room for.
	public get value(): Value | undefined {
		return this.#value;
	}

	public set value(value: Value | undefined) {
		this.#value = value;
		this.#draw();
	}

	// A column each: a turn of a loop, say.
	public get cells(): Value[] {
		return this.#cells;
	}

	public set cells(cells: Value[]) {
		this.#cells = cells;
		this.#draw();
	}

	// How many characters wide its label and each column are, for rows that line up. With none, each is as wide as it is.
	public get widths(): { "label"?: number; "cells"?: number[] } {
		return this.#widths;
	}

	public set widths(widths: { "label"?: number; "cells"?: number[] }) {
		this.#widths = widths;
		this.#draw();
	}

	#part(part: "label" | Pick["part"], { text, kind, hint, picks, picked }: Value, index: number, width?: number): HTMLElement {
		const element = document.createElement("span");

		element.dataset["part"] = part;
		element.textContent = text;

		if (width !== undefined) {
			// eslint-disable-next-line webawesome/no-inline-styles -- dynamic geometry: a column as wide as its widest value
			element.style.width = `${String(width)}ch`;
		}

		if (part === "label") {
			return element;
		}

		element.title = hint ?? text;
		element.toggleAttribute("data-picked", picked === true);

		if (kind !== undefined) {
			element.dataset["kind"] = kind;
		}

		if (part === "lead") {
			element.classList.add(picks === true
				? "wa-color-text-link"
				: "wa-color-text-quiet");
		} else if (KINDS[kind] !== undefined) {
			element.classList.add(KINDS[kind]);
		}

		if (picks === true) {
			element.setAttribute("role", "button");
			element.tabIndex = 0;
			element.addEventListener("click", () => {
				this.dispatchEvent(new CustomEvent("pick", {
					"detail": { "part": part, "index": index } satisfies Pick
				}));
			});
			element.addEventListener("keydown", function(event) {
				if (event.key === "Enter" || event.key === " ") {
					event.preventDefault();
					element.click();
				}
			});
		}

		if (part === "cells") {
			element.addEventListener("mouseenter", () => {
				this.dispatchEvent(new CustomEvent("column", { "detail": index }));
			});
			element.addEventListener("mouseleave", () => {
				this.dispatchEvent(new CustomEvent("column", { "detail": null }));
			});
		}

		return element;
	}

	#draw(): void {
		if (!this.isConnected) {
			return;
		}

		for (const each of this.#own) {
			each.remove();
		}

		const label = this.getAttribute("label") ?? "";

		this.#own = [
			...this.#lead.map((value, index) => this.#part("lead", value, index)),
			...label === ""
				? []
				: [
						this.#part("label", { "text": label }, 0, this.#widths.label)
					],
			...this.#value === undefined
				? []
				: [
						this.#part("value", this.#value, 0)
					],
			...this.#cells.map((value, index) => this.#part("cells", value, index, this.#widths.cells?.[index]))
		];
		this.prepend(...this.#own);
		this.#light();
	}

	#light(): void {
		const lit = this.getAttribute("lit");

		this.#own.filter((each) => each.dataset["part"] === "cells").forEach(function(each, index) {
			each.toggleAttribute("data-lit", String(index) === lit);
		});
	}
}

if (customElements.get("value-row") === undefined) {
	customElements.define("value-row", ValueRow);
}

// `<value-row>` from its options and handlers (theme/component).
export const valueRow = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "value-row": ValueRow }
}
