import type { ActivityRow } from "@brianjenkins94/activity-row";
import { activityRow } from "@brianjenkins94/activity-row";
import { dataTable } from "@brianjenkins94/data-table";
import { detailList } from "@brianjenkins94/detail-list";
import { component } from "theme/component";

// What it takes and fires: its custom-elements.json and `turnCost()`'s options are made from this.
export const definition = {
	"tag": "turn-cost",
	"description": "What a stretch of an agent's work took, on a line: its calls and how many failed, and the tokens it wrote, read again and wasted. It opens to the whole of it, tool by tool.",
	"attributes": {
		"label": "What it's the cost of.",
		"note": "Something small at the line's end, as how long it all took.",
		"busy": "It's still going."
	},
	"slots": {},
	"events": {}
} as const;

export interface ToolCost {
	"name": string;
	"calls": number;
	"failed": number;
	// The middle call's time to its answer, in milliseconds.
	"trip": number;
	// Its answers' tokens, and those times the requests that sent them again.
	"tokens": number;
	"carried": number;
}

export interface Cost {
	// The middle request's time to its answer, in milliseconds.
	"answer": number;
	// Tokens: what the agent wrote, what was sent for the first time, and what was sent again.
	"written": number;
	"added": number;
	"again": number;
	"wasted": { "why": string; "tokens": number }[];
	"tools": ToolCost[];
}

const HEADINGS = [
	"Tool",
	"Calls",
	"Failed",
	"Round trip",
	"Answers",
	"Read again"
];
const ROWS = 8;
const SHORT = new Intl.NumberFormat("en", { "notation": "compact", "maximumSignificantDigits": 3 });

const sum = (amounts: number[]) => amounts.reduce((total, amount) => total + amount, 0);

function took(ms: number) {
	return ms < 1000
		? `${String(Math.round(ms))} ms`
		: `${(ms / 1000).toFixed(1)} s`;
}

function detail(label: string, text: string) {
	const element = document.createElement("div");

	element.dataset["label"] = label;
	element.textContent = text;

	return element;
}

// A cell, sorted by its amount and not by how that's shown.
function cell(amount: number, text: string) {
	const element = document.createElement("td");

	element.dataset["value"] = String(amount);
	element.textContent = text;

	return element;
}

export class TurnCost extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #details = detailList({ "label": "Its tokens" });
	readonly #table = document.createElement("table");
	readonly #row: ActivityRow;
	#cost: Cost | undefined;
	#shown = "";

	public constructor() {
		super();

		const body = document.createElement("div");
		const head = this.#table.createTHead().insertRow();

		for (const [index, heading] of HEADINGS.entries()) {
			const element = document.createElement("th");

			element.textContent = heading;
			element.toggleAttribute("data-sort", true);
			element.toggleAttribute("data-number", index > 0);
			head.append(element);
		}

		this.#table.createTBody();
		body.className = "wa-stack wa-gap-m";
		body.append(this.#details, dataTable({ "label": "Its tools", "empty": "It used no tools.", "pageSize": ROWS, "children": [this.#table] }));
		this.#row = activityRow({ "children": [body] });
	}

	public get cost(): Cost | undefined {
		return this.#cost;
	}

	public set cost(cost: Cost) {
		const now = JSON.stringify(cost);

		this.#cost = cost;

		// (said again as it was, as a page that asks every second does, its table stays as its reader sorted it)
		if (now === this.#shown) {
			return;
		}

		this.#shown = now;

		const { answer, written, added, again, wasted, tools } = cost;
		const calls = sum(tools.map((tool) => tool.calls));
		const failed = sum(tools.map((tool) => tool.failed));
		const waste = sum(wasted.map(({ tokens }) => tokens));

		this.#row.setAttribute("summary", [
			`${calls.toLocaleString("en")} ${calls === 1
				? "call"
				: "calls"}`,
			`${SHORT.format(written)} written`,
			`${SHORT.format(again)} read again`,
			...waste === 0
				? []
				: [`${SHORT.format(waste)} wasted`]
		].join(" · "));

		if (failed === 0) {
			this.#row.removeAttribute("status");
		} else {
			this.#row.setAttribute("status", `${failed.toLocaleString("en")} failed`);
			this.#row.setAttribute("variant", "danger");
		}

		this.#details.replaceChildren(
			detail("Each answer took", took(answer)),
			detail("Written", SHORT.format(written)),
			detail("New to it", SHORT.format(added)),
			detail("Read again", SHORT.format(again)),
			...wasted.map(({ why, tokens }) => detail(`Wasted: ${why}`, SHORT.format(tokens)))
		);
		this.#table.tBodies[0].replaceChildren(...tools.map(function(tool) {
			const row = document.createElement("tr");

			row.append(
				Object.assign(document.createElement("td"), { "textContent": tool.name }),
				cell(tool.calls, tool.calls.toLocaleString("en")),
				cell(tool.failed, tool.failed === 0
					? "0"
					: `${tool.failed.toLocaleString("en")} (${(100 * tool.failed / tool.calls).toFixed(1)}%)`),
				cell(tool.trip, took(tool.trip)),
				cell(tool.tokens, SHORT.format(tool.tokens)),
				cell(tool.carried, SHORT.format(tool.carried))
			);

			return row;
		}));
	}

	public connectedCallback(): void {
		if (this.#row.parentNode !== this) {
			this.append(this.#row);
		}
	}

	public attributeChangedCallback(name: string, _before: string | null, now: string | null): void {
		if (now === null) {
			this.#row.removeAttribute(name);
		} else {
			this.#row.setAttribute(name, now);
		}
	}
}

if (customElements.get("turn-cost") === undefined) {
	customElements.define("turn-cost", TurnCost);
}

// `<turn-cost>` from its options (theme/component), given its `cost`.
export const turnCost = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "turn-cost": TurnCost }
}
