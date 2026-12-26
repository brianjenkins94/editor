import type { LiveCall, LiveValue } from "@brianjenkins94/editor-api";
import type { Range } from "@brianjenkins94/editor-api/anchors";
import { isEntry } from "@brianjenkins94/util/env";

export interface Row { "line": number; "label": string; "name"?: string; "cells": (Cell | undefined)[]; "inline"?: Cell; "group": string; "widths": number[]; "picker"?: Picker; "at"?: Range; "unmade"?: string }

interface Picker { "function": string; "index": number; "count": number }

interface Cell { "text": string; "kind": string }

const MAX_WIDTH = 24;

function kindOf(value: LiveValue): string {
	if (value.kind === "branch" || value.kind === "set" || value.kind === "skip" || value.kind === "given") {
		return value.kind;
	}

	if (/^['"`]/u.test(value.value)) {
		return "string";
	}

	if (/^-?\d/u.test(value.value)) {
		return "number";
	}

	return value.value === "true" || value.value === "false"
		? "boolean"
		: "";
}

function textOf(value: LiveValue): string {
	if (value.kind !== "branch") {
		return value.value;
	}

	return value.value === "0"
		? "then"
		: "else";
}

function cellOf(values: LiveValue[], named: boolean): Cell {
	const last = new Map<string, LiveValue>();

	for (const value of values) {
		last.delete(value.name);
		last.set(value.name, value);
	}

	const shown = [
		...last.values()
	];

	return {
		"text": shown.map((value) => (named
			? `${value.name} = ${textOf(value)}`
			: textOf(value))).join(", "),
		"kind": shown.length === 1
			? kindOf(shown[0])
			: ""
	};
}

function compareTurns(first: string, second: string): number {
	const left = first.split(".").map(Number);
	const right = second.split(".").map(Number);

	for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
		if ((left[index] ?? -1) !== (right[index] ?? -1)) {
			return (left[index] ?? -1) - (right[index] ?? -1);
		}
	}

	return 0;
}

function anchorOf(values: LiveValue[]): { "at"?: Range } {
	const at = values.find((value) => value.at !== undefined)?.at;

	return at === undefined
		? {}
		: { "at": at };
}

function homed(values: LiveValue[]): LiveValue[] {
	const homes = new Map<string, LiveValue>();

	return values.map(function(value) {
		const key = `${value.call}/${value.name}`;

		if (value.kind !== "set") {
			homes.set(key, value);

			return value;
		}

		const home = homes.get(key);

		return home === undefined
			? value
			: {
					...value,
					"line": home.line,
					"turns": home.turns.length === 0
						? []
						: value.turns,
					...home.at === undefined
						? {}
						: { "at": home.at }
				};
	});
}

function labelOf(only: LiveValue, named: boolean, binds: boolean): string {
	if (named) {
		return "";
	}

	if (binds) {
		return `${only.name} =`;
	}

	return only.kind === "return"
		? "return"
		: only.name;
}

function rowOfLine(line: number, lineValues: LiveValue[], ordered: Map<string, string[]>): Row {
	const { call } = lineValues.at(-1);
	const depth = Math.max(...lineValues.map((value) => value.turns.length));
	const inDepth = lineValues.filter((value) => value.turns.length === depth);
	const names = [
		...new Set(inDepth.map((value) => value.name))
	];
	const named = names.length > 1;
	const [only] = inDepth;
	const binds = !named && (only.kind === "bind" || only.kind === "set");
	const label = labelOf(only, named, binds);
	const group = `${call}/${depth}`;
	const unmade = lineValues.findLast((value) => value.kind === "skip" || value.kind === "given")?.value;
	const notMade = unmade === undefined
		? {}
		: { "unmade": unmade };

	if (depth === 0) {
		return {
			"line": line,
			"label": label,
			...binds
				? { "name": only.name }
				: {},
			"cells": [],
			"inline": cellOf(inDepth, named),
			"group": group,
			"widths": [],
			...anchorOf(inDepth),
			...notMade
		};
	}

	const turns = ordered.get(group) ?? [];
	const byTurn = new Map<string, LiveValue[]>();

	for (const value of inDepth) {
		const turn = value.turns.join(".");
		const each = byTurn.get(turn);

		if (each === undefined) {
			byTurn.set(turn, [value]);
		} else {
			each.push(value);
		}
	}

	return {
		"line": line,
		"label": label,
		...binds
			? { "name": only.name }
			: {},
		"cells": turns.map((turn) => {
			const inTurn = byTurn.get(turn);

			return inTurn === undefined
				? undefined
				: cellOf(inTurn, named);
		}),
		"group": group,
		"widths": [],
		...anchorOf(inDepth),
		...notMade
	};
}

const functionOf = (call: LiveCall): string => `${call.name}:${String(call.line)}`;

// What to pick and hold for the Margin to show the turn a value was seen in.
export function turnOf(values: LiveValue[], calls: Map<number, LiveCall>, { "call": id, turns }: Pick<LiveValue, "call" | "turns">): { "picked"?: Picker; "held"?: string } {
	const call = calls.get(id);
	const alike = call === undefined
		? []
		: [
				...calls.values()
			].filter((each) => functionOf(each) === functionOf(call)).map((each) => each.id).toSorted((left, right) => left - right);
	const inOrder = [
		...new Set(homed(values).filter((value) => value.call === id && value.turns.length === turns.length).map((value) => value.turns.join(".")))
	].toSorted(compareTurns);

	return {
		...call === undefined
			? {}
			: {
					"picked": {
						"function": functionOf(call),
						"index": alike.indexOf(id),
						"count": alike.length
					}
				},
		...turns.length === 0
			? {}
			: { "held": `${String(id)}/${String(turns.length)}#${String(inOrder.indexOf(turns.join(".")))}` }
	};
}

export function rowsOf(values: LiveValue[], calls: Map<number, LiveCall>, picked = new Map<string, number>()): Row[] {
	const byFunction = new Map<string, LiveCall[]>();

	for (const call of calls.values()) {
		const key = functionOf(call);

		const each = byFunction.get(key);

		if (each === undefined) {
			byFunction.set(key, [call]);
		} else {
			each.push(call);
		}
	}

	const shown = new Map([...byFunction].map(([key, each]) => {
		const ordered = each.toSorted((left, right) => left.id - right.id);
		const index = Math.min(picked.get(key) ?? ordered.length - 1, ordered.length - 1);

		return [
			key,
			{ "call": ordered[index], "index": index, "count": ordered.length }
		];
	}));
	const shownCalls = new Set([
		0,
		...[
			...shown.values()
		].map((each) => each.call.id)
	]);
	const byLine = new Map<number, LiveValue[]>();

	for (const value of homed(values).filter((candidate) => shownCalls.has(candidate.call))) {
		const each = byLine.get(value.line);

		if (each === undefined) {
			byLine.set(value.line, [value]);
		} else {
			each.push(value);
		}
	}

	const keys = new Map<string, Set<string>>();

	for (const value of [
		...byLine.values()
	].flat()) {
		const group = `${value.call}/${value.turns.length}`;

		keys.set(group, (keys.get(group) ?? new Set()).add(value.turns.join(".")));
	}

	const ordered = new Map([...keys].map(([group, set]) => [
		group,
		[...set].toSorted(compareTurns)
	]));
	const rows: Row[] = [];

	for (const [line, lineValues] of [...byLine].toSorted(([leftLine], [rightLine]) => leftLine - rightLine)) {
		rows.push(rowOfLine(line, lineValues, ordered));
	}

	for (const [key, { call, index, count }] of shown) {
		if (count > 1) {
			const picker = { "function": key, "index": index, "count": count };
			const row = rows.find((candidate) => candidate.line === call.line);

			if (row === undefined) {
				rows.push({
					"line": call.line,
					"label": "",
					"cells": [],
					"group": `${call.id}/0`,
					"widths": [],
					"picker": picker,
					...call.at === undefined
						? {}
						: { "at": call.at }
				});
			} else {
				row.picker = picker;
			}
		}
	}

	rows.sort((left, right) => left.line - right.line);

	for (const group of new Set(rows.map((row) => row.group))) {
		const members = rows.filter((row) => row.group === group);
		const widths = (members[0]?.cells ?? []).map((_, index) => Math.min(MAX_WIDTH, Math.max(1, ...members.map((row) => row.cells[index]?.text.length ?? 0))));

		for (const row of members) {
			row.widths = widths;
		}
	}

	return rows;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// As many values as a run tells of a file (20,000, run/values.ts) draw at once, however they're made.
	const TOLD = 20_000;

	function timed(values: LiveValue[], calls: Map<number, LiveCall>): { "rows": Row[]; "took": number } {
		const started = performance.now();
		const rows = rowsOf(values, calls);

		return { "rows": rows, "took": performance.now() - started };
	}

	// (a run in the editor steps this test, so it's slower than the Margin: there, four times the values may take at most
	// eight times as long, which one pass over them does and a pass for each doesn't)
	function drawn(values: LiveValue[], calls: Map<number, LiveCall>): Row[] {
		const quarter = timed(values.slice(0, values.length / 4), calls);
		const { rows, took } = timed(values, calls);

		assert.ok(took < 1000 || took < quarter.took * 8, `drawn in ${Math.round(took)} ms, a quarter in ${Math.round(quarter.took)} ms`);

		return rows;
	}

	// A helper called that often: its last call's values, on the line that declared them, and how many calls there are
	// to pick another from.
	{
		const calls = new Map<number, LiveCall>();
		const values: LiveValue[] = [];

		for (let id = 1; id <= TOLD / 2; id += 1) {
			calls.set(id, {
				"id": id,
				"name": "add",
				"line": 1,
				"at": [0, 40]
			});
			values.push({
				"line": 2,
				"name": "total",
				"value": "0",
				"kind": "bind",
				"call": id,
				"turns": [],
				"at": [10, 15]
			});
			values.push({
				"line": 3,
				"name": "total",
				"value": String(id),
				"kind": "set",
				"call": id,
				"turns": [],
				"at": [20, 25]
			});
		}

		assert.deepEqual(drawn(values, calls).map((row) => [
			row.line,
			row.label,
			row.inline?.text,
			row.picker
		]), [
			[
				1,
				"",
				undefined,
				{ "function": "add:1", "index": TOLD / 2 - 1, "count": TOLD / 2 }
			],
			[
				2,
				"total =",
				String(TOLD / 2),
				undefined
			]
		]);
	}

	// A loop that long in one call: a column for each turn, and what it adds to on the line that declared it.
	{
		const calls = new Map<number, LiveCall>([
			[
				1,
				{
					"id": 1,
					"name": "sum",
					"line": 1,
					"at": [0, 80]
				}
			]
		]);
		const values: LiveValue[] = [
			{
				"line": 2,
				"name": "total",
				"value": "0",
				"kind": "bind",
				"call": 1,
				"turns": [],
				"at": [10, 15]
			}
		];

		for (let turn = 0; turn < TOLD / 2; turn += 1) {
			values.push({
				"line": 4,
				"name": "doubled",
				"value": String(turn * 2),
				"kind": "bind",
				"call": 1,
				"turns": [turn],
				"at": [30, 37]
			});
			values.push({
				"line": 5,
				"name": "total",
				"value": String(turn),
				"kind": "set",
				"call": 1,
				"turns": [turn],
				"at": [40, 45]
			});
		}

		const rows = drawn(values, calls);

		assert.deepEqual(rows.map((row) => [row.line, row.cells.length, row.inline?.text]), [
			[
				2,
				0,
				String(TOLD / 2 - 1)
			],
			[4, TOLD / 2, undefined]
		]);
	}
}
