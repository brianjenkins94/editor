import { component } from "theme/component";
import { boxDiagram as diagram, variantText } from "theme/styles/components";

// What it takes and fires: its custom-elements.json and `boxDiagram()`'s options are made from this.
export const definition = {
	"tag": "box-diagram",
	"description": "Boxes in columns, and the links between them. Choosing one follows its links.",
	"attributes": {
		"label": "What it's a diagram of, for who can't see it.",
		"chosen": "The box that's chosen, by its id: its links stand out, and say what they are."
	},
	"slots": {},
	"events": {
		"choose": "A box was chosen, or the chosen one again, which lets it go: the event's detail is its id, or null."
	}
} as const;

export interface Box {
	"id": string;
	"column": number;
	"title": string;
	"kind"?: string;
	"lines"?: string[];
	// Its number that matters, at its end.
	"metric"?: string;
}

export interface Link {
	"from": string;
	"to": string;
	"label"?: string;
	// It goes back a column or more, dashed.
	"back"?: boolean;
}

interface Place { "x": number; "y": number; "height": number }

const WIDTH = 216;
const GAP = 64;
const BETWEEN = 14;
const LINE = 17;
const HEAD = 42;
const TOP = 36;
const PADDING = 12;

// About how many characters fit across a box, in its small lines and its title.
const FITS = { "line": 29, "title": 25 };

// Cut to what fits, with an ellipsis: the whole of it is the box's tooltip.
function fit(text: string, most: number): string {
	return text.length <= most
		? text
		: `${text.slice(0, most - 1)}…`;
}

function drawn<Tag extends keyof SVGElementTagNameMap>(tag: Tag, attributes: Record<string, number | string>, ...children: (Node | string)[]): SVGElementTagNameMap[Tag] {
	const element = document.createElementNS("http://www.w3.org/2000/svg", tag);

	for (const [name, value] of Object.entries(attributes)) {
		element.setAttribute(name, String(value));
	}

	element.append(...children);

	return element;
}

export class BoxDiagram extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	#columns: string[] = [];
	#boxes: Box[] = [];
	#links: Link[] = [];

	public connectedCallback(): void {
		this.classList.add(diagram().className);
		this.#draw();
	}

	public attributeChangedCallback(): void {
		this.#draw();
	}

	// Each column's heading, from the left.
	public get columns(): string[] {
		return this.#columns;
	}

	public set columns(columns: string[]) {
		this.#columns = columns;
		this.#draw();
	}

	// Stacked down their columns, in the order they're given.
	public get boxes(): Box[] {
		return this.#boxes;
	}

	public set boxes(boxes: Box[]) {
		this.#boxes = boxes;
		this.#draw();
	}

	public get links(): Link[] {
		return this.#links;
	}

	public set links(links: Link[]) {
		this.#links = links;
		this.#draw();
	}

	#choose(id: string): void {
		const chosen = this.getAttribute("chosen") === id
			? null
			: id;

		if (chosen === null) {
			this.removeAttribute("chosen");
		} else {
			this.setAttribute("chosen", chosen);
		}

		this.dispatchEvent(new CustomEvent("choose", { "detail": chosen }));
	}

	#link(link: Link, places: Map<string, Place>): SVGElement[] {
		const from = places.get(link.from);
		const to = places.get(link.to);

		if (from === undefined || to === undefined) {
			return [];
		}

		const chosen = this.getAttribute("chosen");
		const near = link.from === chosen || link.to === chosen;
		const [start, end, bend] = link.back === true
			? [from.x, to.x + WIDTH, -GAP]
			: [from.x + WIDTH, to.x, GAP / 2];
		const [high, low] = [from.y + from.height / 2, to.y + to.height / 2];

		return [
			drawn(
				"g",
				{
					"data-link": `${link.from} ${link.to}`,
					"opacity": chosen === null || near
						? 1
						: 0.12
				},
				drawn("path", {
					"d": `M ${start} ${high} C ${start + bend} ${high}, ${end - bend} ${low}, ${end} ${low}`,
					"fill": "none",
					"stroke-dasharray": link.back === true
						? "4 4"
						: "none"
				}),
				...link.label !== undefined && near
					? [drawn("text", { "class": "wa-font-size-xs wa-color-text-quiet", "text-anchor": "middle", "x": (start + end) / 2, "y": (high + low) / 2 - 4 }, link.label)]
					: []
			)
		];
	}

	#box({ id, title, kind, lines = [], metric }: Box, { x, y, height }: Place): SVGElement {
		const under = (index: number): number => HEAD + PADDING + index * LINE;
		const box = drawn(
			"g",
			{ "data-box": id, "transform": `translate(${x} ${y})`, "role": "button", "tabindex": 0, "aria-label": title, "aria-pressed": String(this.getAttribute("chosen") === id) },
			drawn("title", {}, [title, kind, ...lines, metric].filter((part) => part !== undefined).join("\n")),
			drawn("rect", { "width": WIDTH, "height": height, "rx": 8 }),
			drawn("text", { "class": "wa-font-size-s wa-font-weight-semibold", "x": PADDING, "y": 20 }, fit(title, FITS.title)),
			drawn("text", { "class": "wa-font-size-xs wa-color-text-quiet", "x": PADDING, "y": 35 }, kind ?? ""),
			...lines.map((line, index) => drawn("text", { "class": "wa-font-size-xs", "data-line": "", "x": PADDING, "y": under(index) }, fit(line, FITS.line))),
			...metric === undefined
				? []
				: [drawn("text", { "class": `wa-font-size-xs wa-font-weight-semibold wa-brand ${variantText().className}`, "x": PADDING, "y": under(lines.length) }, metric)]
		);

		box.addEventListener("click", () => {
			this.#choose(id);
		});
		box.addEventListener("keydown", (event) => {
			if (event.key === "Enter" || event.key === " ") {
				event.preventDefault();
				this.#choose(id);
			}
		});

		return box;
	}

	#draw(): void {
		if (!this.isConnected) {
			return;
		}

		const places = new Map<string, Place>();
		const bottoms = this.#columns.map(() => TOP);

		for (const { id, column, lines = [], metric } of this.#boxes) {
			const rows = lines.length + (metric === undefined ? 0 : 1);
			const height = HEAD + rows * LINE + 8;

			places.set(id, { "x": column * (WIDTH + GAP), "y": bottoms[column], "height": height });
			bottoms[column] += height + BETWEEN;
		}

		// (drawn whole each time, so the box that had the focus is given it back)
		const focused = this.contains(document.activeElement)
			? document.activeElement.getAttribute("data-box")
			: null;

		this.replaceChildren(drawn(
			"svg",
			{ "width": Math.max(0, this.#columns.length * (WIDTH + GAP) - GAP), "height": Math.max(TOP, ...bottoms), "role": "group", "aria-label": this.getAttribute("label") ?? "" },
			...this.#columns.map((column, index) => drawn("text", { "class": "wa-font-size-xs wa-text-uppercase wa-color-text-quiet", "x": index * (WIDTH + GAP), "y": 16 }, column)),
			...this.#links.flatMap((link) => this.#link(link, places)),
			...this.#boxes.map((box) => this.#box(box, places.get(box.id)))
		));

		if (focused !== null) {
			this.querySelector<SVGElement>(`[data-box="${CSS.escape(focused)}"]`)?.focus();
		}
	}
}

if (customElements.get("box-diagram") === undefined) {
	customElements.define("box-diagram", BoxDiagram);
}

// `<box-diagram>` from its options and handlers (theme/component).
export const boxDiagram = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "box-diagram": BoxDiagram }
}
