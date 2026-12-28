import { dataTable } from "./data-table";
import "theme/components/button";
import "theme/page";

function table(head: string[], rows: string[][]) {
	const element = document.createElement("table");
	const body = element.createTBody();

	element.createTHead().insertRow().append(...head.map((text) => Object.assign(document.createElement("th"), { "textContent": text })));

	for (const row of rows) {
		body.insertRow().append(...row.map((text) => Object.assign(document.createElement("td"), { "textContent": text })));
	}

	return element;
}

const HEAD = ["City", "Country", "People", "River"];
const cities = (rows: string[][]) => table(HEAD, rows);
const ROWS = [
	[
		"Lisbon",
		"Portugal",
		"545,796",
		"Tagus"
	],
	[
		"Vienna",
		"Austria",
		"2,005,760",
		"Danube"
	],
	[
		"Porto",
		"Portugal",
		"231,800",
		"Douro"
	]
];

const TRIPS = [
	["Lisbon", "Booked", "316"],
	["Vienna", "Booked", "1,242"],
	["Porto", "Asked for", "87"],
	["Graz", "Booked", "874"],
	["Braga", "Refused", "721"]
];

// Its headings that sort, and the ones of numbers, by name.
function headed(element: HTMLTableElement, sorts: string[], numbers: string[]) {
	for (const cell of element.tHead.rows[0].cells) {
		cell.toggleAttribute("data-sort", sorts.includes(cell.textContent));
		cell.toggleAttribute("data-number", numbers.includes(cell.textContent));
	}

	return element;
}

export const examples = {
	"Filtered, sorted, picked and paged": () => dataTable({
		"label": "Trips",
		"boxed": true,
		"filter": "Filter the trips",
		"columns": true,
		"pickable": true,
		"pageSize": 3,
		"children": [
			headed(table(["City", "Status", "Cost"], TRIPS), ["City", "Cost"], ["Cost"])
		]
	}),
	"With a total": function() {
		const trips = headed(table(["City", "Status", "Cost"], TRIPS), [], ["Cost"]);
		const row = trips.createTFoot().insertRow();

		row.append(Object.assign(document.createElement("td"), { "colSpan": 2, "textContent": "Total" }), Object.assign(document.createElement("td"), { "textContent": "3,240" }));

		return dataTable({
			"label": "Trips and their total",
			"children": [trips]
		});
	},
	"With what can be done about each": function() {
		const trips = table(["City", "Status", ""], TRIPS.slice(0, 3).map(([city, status]) => [city, status, ""]));

		trips.tHead.rows[0].cells[2].toggleAttribute("data-end", true);

		for (const row of trips.tBodies[0].rows) {
			row.cells[2].append(Object.assign(document.createElement("wa-button"), { "appearance": "outlined", "size": "s", "textContent": "Change" }));
		}

		return dataTable({
			"label": "Trips to change",
			"children": [trips]
		});
	},
	"Its rows came": () => dataTable({
		"label": "Cities",
		"empty": "No cities yet.",
		"children": [
			cities(ROWS)
		]
	}),
	"Wider than its room": () => dataTable({
		"label": "Rainfall",
		"children": [
			table([
				"City",
				...Array.from({ "length": 24 }, (_, hour) => `${String(hour)}:00`)
			], ROWS.map(([city]) => [
				city,
				...Array.from({ "length": 24 }, (_, hour) => `${String(hour * 3 % 7)} mm`)
			]))
		]
	}),
	"Long text, wrapped": () => dataTable({
		"label": "Notes",
		"wrap": true,
		"children": [
			table(["City", "Note"], [
				["Lisbon", "Built over seven hills beside the river, with trams steep enough that some streets have a lift instead, and a bridge long enough that the far side has a weather of its own."],
				["Porto", "Across the river from where its wine is kept."]
			])
		]
	}),
	"Loading": () => dataTable({
		"label": "Cities",
		"busy": true,
		"empty": "No cities yet.",
		"children": [
			cities([])
		]
	}),
	"Read again, over its rows": () => dataTable({
		"label": "Cities",
		"busy": true,
		"children": [
			cities(ROWS)
		]
	}),
	"It failed": () => dataTable({
		"label": "Cities",
		"problem": "The atlas can't be reached.",
		"empty": "No cities yet.",
		"children": [
			cities([])
		]
	}),
	"No rows": () => dataTable({
		"label": "Cities",
		"empty": "No cities yet.",
		"children": [
			cities([])
		]
	}),
	"No rows, on a whole page": () => dataTable({
		"label": "Cities",
		"empty": "No cities",
		"about": "One you've been to is listed here.",
		"children": [
			cities([])
		]
	})
};
