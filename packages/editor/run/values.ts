import type { LiveCall, LiveValue, ValuesEvent } from "@brianjenkins94/editor-api";
import type { Told } from "@brianjenkins94/tsval";
import { shown } from "./paused";

// (how many values a file's batch holds before it's sent, and how many a run tells of a file at most: past that, each
// is counted as dropped)
const BATCH = 500;
const KEPT = 20_000;
// (how long after a value it's sent, if nothing's sent it sooner: a program waiting, on its input or a timer, runs nothing
// that would)
const SOON = 100;

export interface Values { "told": (told: Told) => void; "flush": () => void }

interface Telling { "values": LiveValue[]; "calls": LiveCall[]; "told": number; "dropped": number; "sent": boolean }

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
			"sent": false
		};

		files.set(file, telling);

		return telling;
	}

	function flush(): void {
		clearTimeout(soon);
		soon = undefined;

		for (const [file, telling] of [...files].filter(([, each]) => each.values.length > 0 || each.calls.length > 0)) {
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
			telling.sent = true;
		}
	}

	return {
		"told": function({ file, start, end, line, name, kind, value, call, turns }: Told) {
			if (call !== undefined && !known.has(call.id)) {
				known.add(call.id);
				of(call.file).calls.push({
					"id": call.id,
					"name": call.name,
					"line": call.line,
					"at": [call.start, call.end]
				});
			}

			const telling = of(file);

			telling.told += 1;

			if (telling.told > KEPT) {
				telling.dropped += 1;

				return;
			}

			telling.values.push({
				"line": line,
				"name": name,
				"value": kind === "branch"
					? String(Number(value))
					: shown(value),
				"kind": kind,
				"call": call?.id ?? 0,
				"turns": turns,
				"at": [start, end]
			});

			if (telling.values.length >= BATCH) {
				flush();
			} else {
				soon ??= setTimeout(flush, SOON);
			}
		},
		"flush": flush
	};
}
