import { component } from "theme/component";
import { tableLines } from "theme/styles/components";
import "@brianjenkins94/async-view";
import "theme/components/button";
import "theme/components/checkbox";
import "theme/components/dropdown";
import "theme/components/dropdown-item";
import "theme/components/icon";
import "theme/components/input";
import "theme/components/pagination";
import "theme/components/scroller";

// What it takes and fires: its custom-elements.json and `dataTable()`'s options are made from this.
export const definition = {
	"tag": "data-table",
	"description": "A table that says it's loading, what went wrong, or that it has no rows, and whose rows can be filtered, sorted, picked and paged.",
	"attributes": {
		"label": "What the table is of, for who can't see it.",
		"busy": "Its rows are on their way: a spinner, over the ones here already.",
		"problem": "What went wrong, which is said whatever else is set.",
		"empty": "What's said in the table's place while it has no rows.",
		"about": "More about there being none, where that's all a page has.",
		"icon": "The icon over both, by its name in theme/icons: an inbox unless set.",
		"wrap": "Its cells wrap, for long text: each is one line unless set.",
		"boxed": "A line around it.",
		"filter": "A field over it that keeps the rows with what's typed in it: what it says while it's empty.",
		"columns": "A menu over it of the columns it shows.",
		"pickable": "Its rows can be picked, one by one or all that match.",
		"page-size": "How many rows it shows at a time, with the way to the rest under it."
	},
	"slots": {
		"": "The table, one element, which can come later. Its rows can change. A heading with data-sort sorts by its column, one with data-number is over numbers, which end together, and one with data-end over what else does; a cell's data-value is what it sorts by, where that isn't its text."
	},
	"events": {
		"table-sort": "A heading was clicked: its column and whether it's descending. Prevented, the rows stay as they are, for who draws them to put in order.",
		"table-pick": "Which rows are picked changed: the rows."
	}
} as const;

interface Order { "at": number; "descending": boolean }

const textOf = (cell: HTMLElement) => cell.dataset["value"] ?? cell.textContent.trim();
const amountOf = (cell: HTMLElement) => Number(textOf(cell).replaceAll(/[^\d.-]/gu, ""));

// Each of a row's cells and the column it starts in: one that spans several hides with none of them.
function columnsOf(row: HTMLTableRowElement): { "cell": HTMLTableCellElement; "at": number }[] {
	let at = 0;

	return [...row.cells].filter((cell) => cell.dataset["pick"] === undefined).map(function(cell) {
		const starts = at;

		at += cell.colSpan;

		return {
			"cell": cell,
			"at": cell.colSpan === 1
				? starts
				: -1
		};
	});
}

export class DataTable extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #view = document.createElement("async-view");
	readonly #scroller = document.createElement("wa-scroller");
	readonly #above = document.createElement("div");
	readonly #filter = document.createElement("wa-input");
	readonly #columns = document.createElement("wa-dropdown");
	readonly #below = document.createElement("div");
	readonly #count = document.createElement("span");
	readonly #pages = document.createElement("wa-pagination");
	readonly #hidden = new Set<number>();
	readonly #picked = new Set<HTMLTableRowElement>();
	readonly #watch = new MutationObserver(() => { this.#take(); });
	#order: Order | undefined;
	// (its own ordering is left to who draws the rows, where they said so)
	#orders = true;

	public constructor() {
		super();

		const icon = document.createElement("wa-icon");
		const choose = document.createElement("wa-button");

		this.#above.className = "wa-split wa-gap-s";
		this.#below.className = "wa-split wa-gap-s";
		this.#count.className = "wa-caption-m";
		this.#count.setAttribute("role", "status");

		icon.slot = "start";
		icon.setAttribute("name", "search");
		this.#filter.className = "wa-visually-hidden-label";
		this.#filter.setAttribute("type", "search");
		this.#filter.append(icon);
		this.#filter.addEventListener("input", () => {
			this.#pages.page = 1;
			this.#show();
		});

		choose.slot = "trigger";
		choose.setAttribute("appearance", "outlined");
		choose.setAttribute("with-caret", "");
		choose.textContent = "Columns";
		this.#columns.append(choose);
		this.#columns.setAttribute("placement", "bottom-end");
		this.#columns.addEventListener("wa-select", (event) => {
			const at = Number((event as CustomEvent<{ "item": { "value": string } }>).detail.item.value);

			// (it stays open, to choose another)
			event.preventDefault();

			if (!this.#hidden.delete(at)) {
				this.#hidden.add(at);
			}

			this.#show();
		});

		this.#pages.setAttribute("format", "compact");
		this.#pages.addEventListener("wa-page-change", () => { this.#show(); });
	}

	public get picked(): HTMLTableRowElement[] {
		return [...this.#picked];
	}

	// (the table it's given moves into its scroller, and stays the one element a framework draws in)
	public connectedCallback(): void {
		if (this.#view.parentNode !== this) {
			this.classList.add("wa-stack", "wa-gap-s");
			this.append(this.#view);
			this.#view.append(this.#scroller);
		}

		this.#take();
	}

	public disconnectedCallback(): void {
		this.#watch.disconnect();
	}

	public attributeChangedCallback(): void {
		if (this.isConnected) {
			this.#show();
		}
	}

	#take(): void {
		const given = [...this.children].filter((child) => ![this.#above, this.#view, this.#below].includes(child as HTMLDivElement));

		if (given.length > 0) {
			this.#scroller.append(...given);
		}

		this.#show();
	}

	// (what it changes in the table itself isn't news to it)
	#show(): void {
		this.#watch.disconnect();

		const table = this.#scroller.querySelector("table");
		const rows = [
			...table?.tBodies ?? []
		].flatMap((body) => [...body.rows]);

		if (table !== null) {
			this.#head(table);
			this.#sort(rows);
		}

		const matched = this.#matched(rows);

		this.#scroller.className = tableLines({
			"boxed": this.hasAttribute("boxed")
		}).className + " wa-border-radius-m";

		if (table !== null) {
			table.classList.add("wa-hover-rows");
			table.classList.toggle("wa-text-nowrap", !this.hasAttribute("wrap"));

			if (this.hasAttribute("label")) {
				table.setAttribute("aria-label", this.getAttribute("label"));
			}

			this.#pick(table, rows, matched);
			this.#hide(table);
		}

		this.#page(rows, matched);
		this.#say(rows, matched);

		// (its head says little with nothing under it)
		this.#scroller.hidden = matched.length === 0 && ["busy", "problem", "empty"].some((name) => this.#view.hasAttribute(name));
		this.#place(rows);
		this.#watch.observe(this.#scroller, { "childList": true, "subtree": true, "characterData": true });
		this.#watch.observe(this, { "childList": true });
	}

	#matched(rows: HTMLTableRowElement[]): HTMLTableRowElement[] {
		const sought = this.hasAttribute("filter")
			? (this.#filter.value ?? "").trim().toLowerCase()
			: "";

		return rows.filter((row) => sought === "" || row.textContent.toLowerCase().includes(sought));
	}

	// Each heading that sorts is a button, with the way it's sorted beside it.
	#head(table: HTMLTableElement): void {
		for (const row of table.tHead?.rows ?? []) {
			for (const { cell, at } of columnsOf(row)) {
				for (const name of ["data-number", "data-end"].filter((kind) => cell.hasAttribute(kind))) {
					for (const under of [...table.rows]) {
						columnsOf(under).find((other) => other.at === at)?.cell.setAttribute(name, "");
					}
				}

				if (cell.dataset["sort"] !== undefined) {
					this.#sorts(cell, at);
				}
			}
		}
	}

	#sorts(cell: HTMLTableCellElement, at: number): void {
		let button = cell.querySelector<HTMLElement>(":scope > wa-button");

		if (button === null) {
			const icon = document.createElement("wa-icon");

			button = document.createElement("wa-button");
			icon.slot = "end";
			// (named before it's in the page: an icon that's there with no name stays blank)
			icon.setAttribute("name", "arrow-up-down");
			button.setAttribute("appearance", "plain");
			button.className = "wa-font-weight-bold";
			button.append(...cell.childNodes, icon);
			button.addEventListener("click", () => {
				this.#order = { "at": at, "descending": this.#order?.at === at && !this.#order.descending };
				this.#orders = this.dispatchEvent(new CustomEvent("table-sort", {
					"cancelable": true,
					"detail": {
						"column": cell.textContent.trim(),
						"descending": this.#order.descending
					}
				}));
				this.#show();
			});
			cell.append(button);
		}

		const sorted = this.#order?.at === at;

		button.querySelector(":scope > wa-icon").setAttribute("name", !sorted
			? "arrow-up-down"
			: this.#order.descending
				? "arrow-down"
				: "arrow-up");

		if (sorted) {
			cell.setAttribute("aria-sort", this.#order.descending
				? "descending"
				: "ascending");
		} else {
			cell.removeAttribute("aria-sort");
		}
	}

	#sort(rows: HTMLTableRowElement[]): void {
		if (this.#order === undefined || !this.#orders) {
			return;
		}

		const { at, descending } = this.#order;
		const cellOf = (row: HTMLTableRowElement) => columnsOf(row).find((column) => column.at === at)?.cell;
		const before = [...rows];

		rows.sort(function(one, other) {
			const [a, b] = [
				cellOf(one),
				cellOf(other)
			];

			if (a === undefined || b === undefined) {
				return 0;
			}

			const order = a.dataset["number"] === undefined
				? textOf(a).localeCompare(textOf(b), undefined, { "numeric": true })
				: amountOf(a) - amountOf(b);

			return descending
				? -order
				: order;
		});

		if (rows.some((row, index) => row !== before[index])) {
			rows[0].parentNode.append(...rows);
		}
	}

	#pick(table: HTMLTableElement, rows: HTMLTableRowElement[], matched: HTMLTableRowElement[]): void {
		if (!this.hasAttribute("pickable")) {
			return;
		}

		for (const row of this.#picked) {
			if (!rows.includes(row)) {
				this.#picked.delete(row);
			}
		}

		for (const row of [...table.rows]) {
			const isHead = row.parentNode === table.tHead;
			let cell = [...row.cells].find((other) => other.dataset["pick"] !== undefined);

			if (cell === undefined) {
				cell = document.createElement(isHead
					? "th"
					: "td");
				cell.dataset["pick"] = "";

				if (isHead || rows.includes(row)) {
					cell.append(this.#box(isHead
						? "Every row"
						: textOf(row.cells[0]), (on) => {
						for (const each of isHead
							? this.#matched([...table.tBodies].flatMap((body) => [...body.rows]))
							: [row]) {
							if (on) {
								this.#picked.add(each);
							} else {
								this.#picked.delete(each);
							}
						}
					}));
				}

				row.prepend(cell);
			}

			const box = cell.querySelector("wa-checkbox");

			if (box !== null) {
				const some = matched.filter((each) => this.#picked.has(each)).length;

				box.checked = isHead
					? some > 0 && some === matched.length
					: this.#picked.has(row);
				box.indeterminate = isHead && some > 0 && some < matched.length;
				row.toggleAttribute("data-picked", !isHead && this.#picked.has(row));
			}
		}
	}

	#box(label: string, pick: (on: boolean) => void): HTMLElement {
		const box = document.createElement("wa-checkbox");

		box.append(Object.assign(document.createElement("span"), { "className": "wa-visually-hidden", "textContent": label }));
		box.addEventListener("change", () => {
			pick(box.checked);
			this.#show();
			this.dispatchEvent(new CustomEvent("table-pick", {
				"detail": { "rows": this.picked }
			}));
		});

		return box;
	}

	#hide(table: HTMLTableElement): void {
		if (!this.hasAttribute("columns")) {
			return;
		}

		for (const row of [...table.rows]) {
			for (const { cell, at } of columnsOf(row)) {
				cell.hidden = this.#hidden.has(at);
			}
		}

		const named = [
			...table.tHead?.rows ?? []
		].flatMap(columnsOf).filter(({ cell }) => cell.textContent.trim() !== "");
		const items = this.#columns.querySelectorAll("wa-dropdown-item");

		if (items.length === named.length && named.every(({ cell }, index) => items[index].textContent === cell.textContent.trim())) {
			return;
		}

		for (const item of items) {
			item.remove();
		}

		this.#columns.append(...named.map(({ cell, at }) => Object.assign(document.createElement("wa-dropdown-item"), {
			"type": "checkbox",
			"checked": !this.#hidden.has(at),
			"value": String(at),
			"textContent": cell.textContent.trim()
		})));
	}

	#page(rows: HTMLTableRowElement[], matched: HTMLTableRowElement[]): void {
		const size = Number(this.getAttribute("page-size") ?? 0);

		if (size > 0) {
			this.#pages.total = matched.length;
			this.#pages.pageSize = size;
			this.#pages.page = Math.max(1, Math.min(this.#pages.page, Math.ceil(matched.length / size)));
		}

		if (size > 0 || this.hasAttribute("filter")) {
			const shown = new Set(size > 0
				? matched.slice((this.#pages.page - 1) * size, this.#pages.page * size)
				: matched);

			for (const row of rows) {
				row.hidden = !shown.has(row);
			}
		}
	}

	#say(rows: HTMLTableRowElement[], matched: HTMLTableRowElement[]): void {
		for (const name of [
			"busy",
			"problem",
			"empty",
			"about",
			"icon"
		]) {
			let value = this.getAttribute(name);

			if (rows.length > 0 && (name === "empty" || name === "about")) {
				value = name === "empty" && matched.length === 0
					? "Nothing matches."
					: null;
			}

			if (value === null) {
				this.#view.removeAttribute(name);
			} else if (this.#view.getAttribute(name) !== value) {
				this.#view.setAttribute(name, value);
			}
		}

		this.#count.textContent = this.hasAttribute("pickable")
			? `${String(this.#picked.size)} of ${String(rows.length)} rows picked`
			: "";
	}

	#place(rows: HTMLTableRowElement[]): void {
		const filter = this.getAttribute("filter") ?? "";
		const above = [
			...this.hasAttribute("filter")
				? [this.#filter]
				: [],
			...this.hasAttribute("columns")
				? [this.#columns]
				: []
		];
		const below = [
			...this.hasAttribute("pickable")
				? [this.#count]
				: [],
			...this.hasAttribute("page-size")
				? [this.#pages]
				: []
		];

		this.#filter.label = filter;
		this.#filter.placeholder = filter;
		this.#pages.label = `Pages of ${this.getAttribute("label") ?? "the table"}`;

		// (moving one that has the focus would lose it)
		for (const [bar, parts] of [
			[this.#above, above],
			[this.#below, below]
		] as const) {
			if (parts.length !== bar.children.length || parts.some((part, index) => bar.children[index] !== part)) {
				bar.replaceChildren(...parts);
			}

			if (parts.length === 0 || rows.length === 0) {
				bar.remove();
			} else if (bar.parentNode !== this) {
				this.insertBefore(bar, bar === this.#above
					? this.#view
					: null);
			}
		}
	}
}

if (customElements.get("data-table") === undefined) {
	customElements.define("data-table", DataTable);
}

// `<data-table>` from its options (theme/component).
export const dataTable = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "data-table": DataTable }
}
