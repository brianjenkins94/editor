import type { LiveCall, LiveValue, ValuesEvent } from "@brianjenkins94/editor-api";
import type { Told } from "@brianjenkins94/tsval";
import { isEntry } from "@brianjenkins94/util/env";
import { shown } from "./paused";

// (how many values a file's batch holds before it's sent, and how many a run tells of a file at most: past that, each
// is counted as dropped)
const BATCH = 500;
const KEPT = 20_000;
// (how much of a value's text is told: a build's are whole source files, which filled the workspace as they were kept)
const LONGEST = 500;
// (how long after a value it's sent, if nothing's sent it sooner: a program waiting, on its input or a timer, runs nothing
// that would)
const SOON = 100;
// (the worker's timers as they were when this loaded: a program's global is the worker's, so what it puts there in their
// place would run as a value is told)
const { "setTimeout": workerSetTimeout, "clearTimeout": workerClearTimeout } = globalThis;

export interface Values { "told": (told: Told) => void; "flush": () => void }

function textOf(value: unknown): string {
	const text = shown(value);

	return text.length > LONGEST
		? `${text.slice(0, LONGEST)}… (${String(text.length)} characters)`
		: text;
}

interface Telling { "values": LiveValue[]; "calls": LiveCall[]; "told": number; "dropped": number; "reported": number; "sent": boolean }

// What tsval tells of each value, as the run contract's values events (D-14): by file, each value with the call it was
// made in, a call told once, in its function's file, and the file's text with its first batch. A batch goes as it fills,
// soon after its first value, and as `flush` is called: at a stop, and as the run ends. So a run that's stopped, its
// worker ended, has told what it made before it waited.
export function batchValues(send: (event: ValuesEvent) => void, read: (file: string) => string): Values {
	const files = new Map<string, Telling>();
	const known = new Set<number>();
	let soon: ReturnType<typeof setTimeout> | undefined;

	function of(file: string): Telling {
		const telling = files.get(file) ?? {
			"values": [],
			"calls": [],
			"told": 0,
			"dropped": 0,
			"reported": 0,
			"sent": false
		};

		files.set(file, telling);

		return telling;
	}

	function flush(): void {
		workerClearTimeout(soon);
		soon = undefined;

		for (const [file, telling] of [...files].filter(([, each]) => each.values.length > 0 || each.calls.length > 0 || each.dropped > each.reported)) {
			send({
				"file": file,
				"values": telling.values,
				"calls": telling.calls,
				"dropped": telling.dropped,
				...telling.sent
					? {}
					: {
							"source": read(file)
						}
			});
			telling.values = [];
			telling.calls = [];
			telling.reported = telling.dropped;
			telling.sent = true;
		}
	}

	return {
		"told": function({ file, start, end, line, name, kind, value, call, turns }: Told) {
			// (told only in a run that keeps where values came from, which none here asks for yet: F-226)
			if (kind === "put") {
				return;
			}

			const telling = of(file);

			telling.told += 1;

			// (a call is told for a value that's kept: one past the cap would be kept for nothing, and a long run makes
			// millions)
			if (telling.told > KEPT) {
				telling.dropped += 1;

				return;
			}

			if (call !== undefined && !known.has(call.id)) {
				known.add(call.id);
				of(call.file).calls.push({
					"id": call.id,
					"name": call.name,
					"line": call.line,
					"at": [call.start, call.end]
				});
			}

			telling.values.push({
				"line": line,
				"name": name,
				"value": kind === "branch"
					? String(Number(value))
					: textOf(value),
				"kind": kind,
				"call": call?.id ?? 0,
				"turns": turns,
				"at": [start, end]
			});

			if (telling.values.length >= BATCH) {
				flush();
			} else {
				soon ??= workerSetTimeout(flush, SOON);
			}
		},
		"flush": flush
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const sent: ValuesEvent[] = [];
	const values = batchValues(function(event) {
		sent.push(event);
	}, () => "let total = 0;");

	// A run tells a file's values up to the cap, each with the call it was made in, and past it counts each as dropped,
	// with nothing kept of its call: a long run's values hold no more of its memory than the Margin shows.
	for (let id = 1; id <= KEPT + 5; id += 1) {
		values.told({
			"file": "/src/total.ts",
			"start": 4,
			"end": 9,
			"line": 1,
			"name": "total",
			"kind": "bind",
			"value": id,
			"call": {
				"id": id,
				"name": "add",
				"file": "/src/total.ts",
				"line": 1,
				"start": 0,
				"end": 20
			},
			"turns": []
		});
	}

	values.flush();

	assert.equal(sent.flatMap((event) => event.values).length, KEPT);
	assert.equal(sent.flatMap((event) => event.calls).length, KEPT);
	assert.equal(sent.at(-1).dropped, 5);
	assert.equal(sent[0]["source"], "let total = 0;");

	// A value is sent on the worker's own timer, as it was when this loaded: a program's global is the worker's, and one
	// that puts its own setTimeout there, as almostnode's runtime.ts test does, would run again as each value is told.
	const { "setTimeout": hostSetTimeout } = globalThis;
	const later = batchValues(function(event) {
		sent.push(event);
	}, () => "let total = 0;");

	sent.length = 0;
	globalThis.setTimeout = function() {
		throw new Error("The program's setTimeout was called.");
	} as unknown as typeof setTimeout;

	try {
		later.told({
			"file": "/src/total.ts",
			"start": 4,
			"end": 9,
			"line": 1,
			"name": "total",
			"kind": "bind",
			"value": 1,
			"turns": []
		});
	} finally {
		globalThis.setTimeout = hostSetTimeout;
	}

	await new Promise(function(resolve) {
		hostSetTimeout(resolve, SOON * 2);
	});
	assert.deepEqual(sent.flatMap((event) => event.values.map((value) => value.value)), ["1"]);

	// A long value is told cut short, with how long it is, so a run that handles whole files keeps none of them.
	sent.length = 0;
	later.told({
		"file": "/src/total.ts",
		"start": 4,
		"end": 9,
		"line": 1,
		"name": "source",
		"kind": "bind",
		"value": "x".repeat(40_000),
		"turns": []
	});
	later.flush();
	assert.equal(sent[0].values[0].value, `"${"x".repeat(LONGEST - 1)}… (40002 characters)`);
}
