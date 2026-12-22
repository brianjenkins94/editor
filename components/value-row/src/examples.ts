import type { Value } from "./value-row";
import { valueRow } from "./value-row";
import "theme/components/input";
import "theme/page";

const long: Value = { "text": `"Hello, ${"and hello again, ".repeat(12)}goodbye"`, "kind": "string" };

// Rows under one another light the column the pointer is on in each.
function lines() {
	const holder = document.createElement("div");
	const rows = ["name", "total"].map((label) => valueRow({
		"label": label,
		"onColumn": function(event) {
			const { detail } = event as CustomEvent<number | null>;

			for (const row of rows) {
				if (detail === null) {
					row.removeAttribute("lit");
				} else {
					row.setAttribute("lit", String(detail));
				}
			}
		}
	}));
	const [name, total] = rows;

	name.cells = ["ann", "beatrice", "cy"].map((text) => ({
		"text": `"${text}"`,
		"kind": "string",
		"picks": true,
		"picked": text === "cy"
	}));
	total.cells = [3, 11, 13].map((count) => ({
		"text": String(count),
		"kind": "number"
	}));

	for (const row of rows) {
		row.widths = {
			"label": 6,
			"cells": [12, 12, 12]
		};
	}

	holder.append(...rows);

	return holder;
}

// Which call of a function the lines show, on its own line.
const calls = [
	{ "text": "‹", "picks": true },
	{ "text": "2/5" },
	{ "text": "›", "picks": true }
];

export const examples = {
	"Two lines, a column for each time round": lines,
	"Which call, and what it was given": () => Object.assign(valueRow({ "label": "name" }), {
		"lead": calls,
		"value": { "text": "\"cy\"", "kind": "string" }
	}),
	"Cut short": () => Object.assign(valueRow({ "label": "said" }), { "value": long }),
	"Open, so whole": () => Object.assign(valueRow({ "label": "said", "open": true }), { "value": long }),
	"Each kind of value": () => Object.assign(valueRow({ "label": "kinds" }), {
		"cells": [
			"number",
			"string",
			"boolean",
			"object",
			"branch",
			"set",
			"skip"
		].map((kind) => ({ "text": kind, "kind": kind }))
	}),
	"A field at its end": function() {
		const field = Object.assign(document.createElement("wa-input"), { "size": "s", "value": "--watch" });

		field.setAttribute("aria-label", "argv");

		return valueRow({
			"label": "argv",
			"children": [field]
		});
	},
	"Something to do about it": () => Object.assign(valueRow({
		"label": "wrote",
		"actions": [
			Object.assign(document.createElement("span"), { "textContent": "Allow" })
		]
	}), {
		"value": { "text": "out.txt" }
	})
};
