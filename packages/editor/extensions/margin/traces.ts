/**
 * silo — a run's trace (pure, zero-dep): what one run of a file did, line by line — the values things were, the calls it
 * made, how it ended — kept so the runs of a file stay (the editor's balls: editor RUNTIME-EVIDENCE.md, *Runs kept, as
 * balls*), deduped. On this machine only: a run's values can hold anything it read, so they never go in git (decided
 * 2026-10-26) — what runs observed is shared as evidence, summed (evidence.ts).
 *
 *   .silo/local/values/<file>/<at>.<key>.clp    what a run kept on this machine saw: its values as they were, and the text it ran
 *
 * A run is identified by its code: the BABLR span ids of the top-level declarations it executed (`declarations`) — content
 * hashes, so a reformat, a comment or an edit to code it didn't run leaves them as they were, and an edit inside one
 * changes it — and each value by the span around it. It's the same run as another (`traceKey`) when those, its inputs,
 * values and end are the same: kept once, counted (./runs). (A run without its declarations — its text couldn't be
 * parsed — is identified by its text's blob oid and lines.)
 */

import type { Trigger } from "@brianjenkins94/util/silo/policy";
import { isEntry } from "@brianjenkins94/util/env";
import { digest } from "@brianjenkins94/util/silo/graph";

/** A value a run put on a line (the editor's live values): where (`line`, its offsets in the text that ran `at`, and
 *  `span`, the id of the BABLR span around it — the same through a reformat, an edit elsewhere or a move), whose
 *  (`name`), what kind (bound, returned, a branch, a call skipped or given…), in which call and loop turns — and the
 *  value as previewed. */
export interface TraceValue { "line": number; "name": string; "kind": string; "call": number; "turns": number[]; "at"?: [number, number]; "span"?: string; "value"?: string }

/** A call a run made of one of its functions (its first line, and offsets). */
export interface TraceCall { "id": number; "name": string; "line": number; "at"?: [number, number] }

/** How a run ended short: crashed or stopped, on a line — and, kept locally, what it said. */
export interface TraceEnd { "kind": "crashed" | "stopped"; "line": number; "at"?: [number, number]; "message"?: string }

/** One run of a file. */
export interface RunTrace {
	/** The run's id (its first, of the runs it stands for). */
	"id": string;
	/** The file, from the workspace root, and the git blob oid of the text that ran (where it came from: the run is
	 *  identified by `declarations`, when it has them). */
	"file": string;
	"oid": string;
	/** The BABLR span ids of the file's top-level declarations the run executed (sorted): its code. Content hashes — a
	 *  reformat or a comment doesn't change one, an edit inside it does — so the run is the same run, and still current,
	 *  for as long as each of them is in the text. */
	"declarations"?: string[];
	/** Who started it. */
	"trigger": Trigger;
	/** When it (last) ran, ISO; how many runs it stands for. */
	"at": string;
	"count": number;
	"end"?: TraceEnd;
	/** What it read from outside, as `<capability> <resource>` (sorted): none, and its values are its code's. */
	"inputs": string[];
	"values": TraceValue[];
	"calls": TraceCall[];
	/** The text that ran, for placing its values. */
	"source"?: string;
}

/** A span of a text (BABLR's, as the editor's `annotations.spans` gives them): its content-addressed id and range. */
export interface Span { "id": string; "start": number; "end": number }

/** The text's top-level declarations: the spans nothing but the whole program contains. */
function topLevel(spans: Span[]): Span[] {
	const sorted = spans.toSorted((left, right) => left.start - right.start || right.end - left.end);
	const root = sorted.find((span) => sorted.every((other) => other.start >= span.start && other.end <= span.end));
	const tops: Span[] = [];

	for (const span of sorted) {
		if (span !== root && (tops.length === 0 || span.start >= tops[tops.length - 1].end)) {
			tops.push(span);
		}
	}

	return tops;
}

/** The smallest span around `[start, end)`, if one is (what a value keeps, to be found through edits elsewhere). */
export function spanAround(spans: Span[], start: number, end: number): Span | undefined {
	let best: Span | undefined;

	for (const span of spans) {
		if (span.start <= start && end <= span.end && (best === undefined || span.end - span.start < best.end - best.start)) {
			best = span;
		}
	}

	return best;
}

/** The top-level declarations (ids, sorted) holding any of `ranges` — what a run's executed statements were in. */
export function declarationsHolding(spans: Span[], ranges: [number, number][]): string[] {
	const tops = topLevel(spans);
	const ids = new Set<string>();

	for (const [start] of ranges) {
		const top = tops.find((span) => span.start <= start && start < span.end);

		if (top !== undefined) {
			ids.add(top.id);
		}
	}

	return [...ids].toSorted();
}

/** A run's trace, placed in its code: the declarations it ran, and the span around each value. */
export function placedIn(spans: Span[], trace: RunTrace, executed: [number, number][]): RunTrace {
	const declarations = declarationsHolding(spans, [
		...executed,
		...[
			...trace.values,
			...trace.calls
		].flatMap(({ at }) => (at === undefined
			? []
			: [at]))
	]);

	return {
		...trace,
		...declarations.length === 0
			? {}
			: { "declarations": declarations },
		"values": trace.values.map((value) => {
			const span = value.at === undefined
				? undefined
				: spanAround(spans, ...value.at);

			return span === undefined
				? value
				: { ...value, "span": span.id };
		})
	};
}

/** An input as a run lists it: a URL without its query and fragment (a token rides there), anything else as it is. */
export function inputOf(capability: string, resource: string): string {
	const shown = capability.startsWith("net")
		? resource.replace(/[?#].*$/u, "")
		: resource;

	return `${capability} ${shown}`.trim();
}

/** What makes a run the same run as another: the text it ran, its inputs, its values and its end. */
export function traceKey(trace: RunTrace): string {
	// By its code's spans when it has them — a reformat, a comment or an edit to code it didn't run leaves it the same
	// run — else by the exact text and lines.
	if (trace.declarations !== undefined && trace.declarations.length > 0) {
		return digest(JSON.stringify([
			trace.declarations,
			trace.inputs,
			trace.values.map((each) => [
				each.span ?? each.line,
				each.name,
				each.kind,
				each.call,
				each.turns,
				each.value ?? null
			]),
			trace.end === undefined
				? null
				: [trace.end.kind]
		]));
	}

	return digest(JSON.stringify([
		trace.oid,
		trace.inputs,
		trace.values.map((each) => [
			each.line,
			each.name,
			each.kind,
			each.call,
			each.turns,
			each.value ?? null
		]),
		trace.end === undefined
			? null
			: [trace.end.kind, trace.end.line]
	]));
}

if (isEntry(import.meta)) {
	void (async function() {
		const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
		const run = (id: string, values: TraceValue[], inputs: string[] = [], at = "2026-10-22T10:00:00.000Z"): RunTrace => ({
			"id": id,
			"file": "src/a.js",
			"oid": "abc",
			"trigger": "edit",
			"at": at,
			"count": 1,
			"inputs": inputs,
			"values": values,
			"calls": [],
			"source": "const x = 1;"
		});
		const x = (value: string): TraceValue => ({
			"line": 0,
			"name": "x",
			"kind": "bind",
			"call": 0,
			"turns": [],
			"value": value
		});

		assert.equal(inputOf("net", "https://api.example.com/rates?key=SECRET#x"), "net https://api.example.com/rates");
		assert.equal(inputOf("fs:read", "/workspace/.env"), "fs:read /workspace/.env");

		// Spans: a program [0,40) of two declarations, [0,15) (with a statement [2,10) and a value [4,6) in it) and [20,38).
		const spans: Span[] = [
			{ "id": "prog", "start": 0, "end": 40 },
			{ "id": "fnA", "start": 0, "end": 15 },
			{ "id": "stmt", "start": 2, "end": 10 },
			{ "id": "val", "start": 4, "end": 6 },
			{ "id": "fnB", "start": 20, "end": 38 }
		];

		assert.deepEqual(topLevel(spans).map((span) => span.id), ["fnA", "fnB"]);
		assert.equal(spanAround(spans, 4, 6)?.id, "val");
		assert.equal(spanAround(spans, 3, 9)?.id, "stmt");
		assert.deepEqual(declarationsHolding(spans, [
			[3, 9],
			[25, 30],
			[16, 18]
		]), ["fnA", "fnB"], "what's between declarations holds nothing");

		// Identified by its code: its lines moved (an edit above, a reformat) — the same run; a declaration it ran changed —
		// another.
		const placed = (line: number, declarations = ["fnA"]): RunTrace => ({
			...run("s", [
				{
					...x("1"),
					"line": line,
					"span": "val"
				}
			]),
			"declarations": declarations
		});

		assert.equal(traceKey(placed(0)), traceKey({
			...placed(7),
			"oid": "moved"
		}));
		assert.notEqual(traceKey(placed(0)), traceKey(placed(0, ["fnA2"])));
		assert.notEqual(traceKey(run("a", [
			x("1")
		])), traceKey({
			...run("a", [
				x("1")
			]),
			"oid": "other"
		}), "no declarations: by its text");
	})();
}
