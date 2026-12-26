import { isEntry } from "@brianjenkins94/util/env";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export interface Hit { "row": number; "path": (string | number)[]; "value": string }

// (one number: every one is it)
type Numbers = number | number[] | { "steps": number[] };

// (an object's kind is its keys, so records of the same keys share columns)
type Kind = "null" | "true" | "false" | "number" | "string" | "array" | string[];

interface Column { "kinds": [Kind, unknown?][]; "which"?: Numbers }

interface Items { "lengths": Numbers; "items": Column }

function packNumbers(values: number[]): Numbers {
	if (values.length > 0 && values.every((value) => value === values[0])) {
		return values[0];
	}

	if (!values.every((value) => Number.isSafeInteger(value))) {
		return values;
	}

	const steps = values.map((value, index) => value - (values[index - 1] ?? 0));

	return steps.every((step) => Number.isSafeInteger(step)) && JSON.stringify(steps).length < JSON.stringify(values).length
		? { "steps": steps }
		: values;
}

function unpackNumbers(packed: Numbers, count: number): number[] {
	if (typeof packed === "number") {
		return Array.from({ "length": count }, () => packed);
	}

	if (Array.isArray(packed)) {
		return packed;
	}

	let at = 0;

	return packed.steps.map(function(step) {
		at += step;

		return at;
	});
}

function kindOf(value: Json): Kind {
	if (value === null || typeof value === "boolean") {
		return String(value) as Kind;
	}

	if (Array.isArray(value)) {
		return "array";
	}

	return typeof value === "object"
		? Object.keys(value).filter((key) => value[key] !== undefined)
		: typeof value as Kind;
}

function packColumn(values: Json[], idOf: (text: string) => number): Column {
	const kinds = new Map<string, { "kind": Kind; "values": Json[]; "index": number }>();
	const which = values.map((value) => {
		const kind = kindOf(value);
		const key = typeof kind === "string"
			? kind
			: JSON.stringify(kind);
		let known = kinds.get(key);

		if (known === undefined) {
			known = { "kind": kind, "values": [], "index": kinds.size };
			kinds.set(key, known);
		}

		known.values.push(value);

		return known.index;
	});

	return {
		"kinds": [
			...kinds.values()
		].map(({ kind, "values": alike }) => {
			if (Array.isArray(kind)) {
				return [
					kind,
					kind.map((key) => packColumn(alike.map((value) => value[key]), idOf))
				];
			}

			switch (kind) {
				case "number":
					return [
						kind,
						packNumbers(alike as number[])
					];
				case "string":
					return [
						kind,
						packNumbers((alike as string[]).map(idOf))
					];
				case "array":
					return [
						kind,
						{
							"lengths": packNumbers((alike as Json[][]).map((items) => items.length)),
							"items": packColumn((alike as Json[][]).flat(), idOf)
						}
					];
				default:
					return [kind];
			}
		}),
		...kinds.size > 1
			? {
					"which": packNumbers(which)
				}
			: {}
	};
}

function unpackKind(kind: Kind, packed: unknown, count: number, strings: string[]): Json[] {
	if (Array.isArray(kind)) {
		const columns = (packed as Column[]).map((column) => unpackColumn(column, count, strings));

		return Array.from({ "length": count }, (_, row) => Object.fromEntries(kind.map((key, index) => [key, columns[index][row]])));
	}

	switch (kind) {
		case "number":
			return unpackNumbers(packed as Numbers, count);
		case "string":
			return unpackNumbers(packed as Numbers, count).map((id) => strings[id]);
		case "array": {
			const lengths = unpackNumbers((packed as Items).lengths, count);
			const items = unpackColumn((packed as Items).items, lengths.reduce((sum, length) => sum + length, 0), strings);
			let at = 0;

			return lengths.map(function(length) {
				at += length;

				return items.slice(at - length, at);
			});
		}

		default:
			return Array.from({ "length": count }, () => JSON.parse(kind));
	}
}

function unpackColumn({ kinds, which }: Column, count: number, strings: string[]): Json[] {
	if (which === undefined) {
		return kinds.length === 0
			? []
			: unpackKind(kinds[0][0], kinds[0][1], count, strings);
	}

	const order = unpackNumbers(which, count);
	const counts = kinds.map(() => 0);

	for (const kind of order) {
		counts[kind] += 1;
	}

	const values = kinds.map(([kind, packed], index) => unpackKind(kind, packed, counts[index], strings));
	const next = kinds.map(() => 0);

	return order.map(function(kind) {
		next[kind] += 1;

		return values[kind][next[kind] - 1];
	});
}

async function zip(value: unknown): Promise<Uint8Array<ArrayBuffer>> {
	return new Uint8Array(await new Response(new Blob([
		JSON.stringify(value)
	]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
}

async function unzip(bytes: Uint8Array<ArrayBuffer>): Promise<unknown> {
	return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).json();
}

// (the strings' length, the strings, then the columns: a search opens the columns only when a string matches)
const LENGTH = 4;

export async function compact(rows: readonly unknown[]): Promise<Uint8Array<ArrayBuffer>> {
	const ids = new Map<string, number>();
	const column = packColumn(rows as Json[], (text) => {
		let id = ids.get(text);

		if (id === undefined) {
			id = ids.size;
			ids.set(text, id);
		}

		return id;
	});
	const strings = await zip([
		...ids.keys()
	]);
	const columns = await zip({ "rows": rows.length, "column": column });
	const bytes = new Uint8Array(LENGTH + strings.length + columns.length);

	new DataView(bytes.buffer).setUint32(0, strings.length);
	bytes.set(strings, LENGTH);
	bytes.set(columns, LENGTH + strings.length);

	return bytes;
}

function columnsAt(bytes: Uint8Array<ArrayBuffer>): number {
	return LENGTH + new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
}

async function stringsOf(bytes: Uint8Array<ArrayBuffer>): Promise<string[]> {
	return await unzip(bytes.subarray(LENGTH, columnsAt(bytes))) as string[];
}

async function rowsOf(bytes: Uint8Array<ArrayBuffer>, strings: string[]): Promise<Json[]> {
	const { rows, column } = await unzip(bytes.subarray(columnsAt(bytes))) as { "rows": number; "column": Column };

	return unpackColumn(column, rows, strings);
}

export async function rebuild(bytes: Uint8Array<ArrayBuffer>): Promise<Json[]> {
	return rowsOf(bytes, await stringsOf(bytes));
}

export async function search(bytes: Uint8Array<ArrayBuffer>, matches: (text: string) => boolean): Promise<Hit[]> {
	const strings = await stringsOf(bytes);
	const matching = new Set(strings.filter(matches));

	if (matching.size === 0) {
		return [];
	}

	const hits: Hit[] = [];

	for (const [row, record] of (await rowsOf(bytes, strings)).entries()) {
		(function recurse(value: Json, path: Hit["path"]) {
			if (typeof value === "string") {
				if (matching.has(value)) {
					hits.push({ "row": row, "path": path, "value": value });
				}
			} else if (Array.isArray(value)) {
				for (const [index, item] of value.entries()) {
					recurse(item, [...path, index]);
				}
			} else if (value !== null && typeof value === "object") {
				for (const [key, item] of Object.entries(value)) {
					recurse(item, [...path, key]);
				}
			}
		})(record, []);
	}

	return hits;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const text = (rows: unknown[]) => rows.map((row) => JSON.stringify(row)).join("\n");

	const odd: unknown[] = [
		{
			"level": "info",
			"at": 1798297589406,
			"request": { "version": 2 }
		},
		{
			"at": 1798297589407,
			"level": "info",
			"request": { "version": 2 }
		},
		{
			"level": "info",
			"at": 1798297589408,
			"request": {
				"tags": [
					"a",
					"b",
					["c", null]
				],
				"steps": [
					{ "line": 3 },
					{ "line": 1, "name": "x" }
				]
			}
		},
		"a line of its own",
		{ "level": null, "at": 1.5e300, "request": [] },
		{ "level": true, "at": -0.25, "request": {} },
		JSON.parse("{ \"__proto__\": { \"polluted\": \"no\" }, \"\": \"\" }"),
		[],
		false,
		{
			"level": "info",
			"at": 1798297589409,
			"request": { "version": 2 }
		}
	];

	assert.equal(text(await rebuild(await compact(odd))), text(odd), "records come back as they were, in their order, their keys in theirs");
	assert.deepEqual(await rebuild(await compact([])), []);

	const runs = Array.from({ "length": 8 }, (_, run) => ({
		"id": `run ${run}`,
		"values": Array.from({ "length": 3000 }, (_, turn) => ({
			"line": 4 + turn % 3,
			"name": ["total", "row", "index"][turn % 3],
			"at": [120 + turn % 3 * 40, 131 + turn % 3 * 40],
			"turns": [
				Math.floor(turn / 3)
			],
			"value": String(turn * (run + 7) % 1009)
		}))
	}));
	const kept = await compact(runs);

	assert.deepEqual(await rebuild(kept), runs);

	const { "length": zipped } = new Uint8Array(await new Response(new Blob([
		text(runs)
	]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());

	assert.ok(kept.length < zipped * 0.75, `kept smaller than zipped lines are: ${kept.length} bytes, and ${zipped}`);

	assert.deepEqual(await search(kept, (string) => string === "run 5"), [
		{
			"row": 5,
			"path": ["id"],
			"value": "run 5"
		}
	]);

	const [hit] = await search(kept, (string) => string === "1008");

	assert.equal(runs[hit.row][hit.path[0]][hit.path[1]][hit.path[2]], "1008", "a hit says where its string is");

	const unreadable = kept.slice();

	unreadable.fill(0, columnsAt(unreadable));
	assert.deepEqual(await search(unreadable, (string) => string === "nowhere"), [], "what isn't there is answered from the strings alone");
}
