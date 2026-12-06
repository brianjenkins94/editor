import type { LiveValue, ValuesEvent } from "@brianjenkins94/editor-api";
import type * as vscodeApi from "vscode";
import { isEntry } from "@brianjenkins94/util/env";
import { CHANNEL } from "../shared/coverage";

// A time a page breakpoint's line ran: which time it was, the event the page was handling, and what was in scope, each
// name with its value as the Margin shows it.
export interface StopHit { "n": number; "event"?: string; "values": [string, string][] }

// A page breakpoint, as a realm kept it (shared/evidence-runtime.ts): its file in the workspace and the version that
// ran, the range of the statement it's before, the functions it's in, and its last hits.
export interface RecordedStop { "file": string; "version": string; "at": [number, number, number, number]; "where": string; "hits": StopHit[] }

interface Told { "answer": "stops"; "realm": string; "stops": RecordedStop[] }

// Each enabled breakpoint's line (1-based) in a file under `folder`, by the file's path.
export function breakpointsOf(vscode: typeof vscodeApi, folder: string): Map<string, number[]> {
	const lines = new Map<string, number[]>();

	for (const breakpoint of vscode.debug.breakpoints) {
		if (breakpoint instanceof vscode.SourceBreakpoint && breakpoint.enabled && breakpoint.location.uri.path.startsWith(folder + "/")) {
			const { path } = breakpoint.location.uri;

			lines.set(path, [
				...lines.get(path) ?? [],
				breakpoint.location.range.start.line + 1
			].toSorted((one, other) => one - other));
		}
	}

	return lines;
}

// What a realm whose name starts with `tag` kept at its breakpoints, each time it tells them: all of them, each with
// its last hits.
export function onStops(tag: string, listener: (stops: RecordedStop[]) => void): () => void {
	const channel = new BroadcastChannel(CHANNEL);

	channel.addEventListener("message", function(event: MessageEvent<Told>) {
		const { answer, realm, stops } = event.data;

		if (answer === "stops" && realm.startsWith(tag)) {
			listener(stops);
		}
	});

	return function() {
		channel.close();
	};
}

function offsetOf(source: string, line: number, character: number): number {
	let at = 0;

	for (let each = 0; each < line; each += 1) {
		const next = source.indexOf("\n", at);

		if (next === -1) {
			return source.length;
		}

		at = next + 1;
	}

	return at + character;
}

// A file's page breakpoints as the Margin shows them, in place of what it showed of them before: on each one's line,
// a column per hit, the event first (`during`), then what was in scope.
export function stopsValues(file: string, source: string, stops: RecordedStop[]): ValuesEvent {
	return {
		"file": file,
		"source": source,
		"replace": true,
		"calls": [],
		"dropped": 0,
		"values": stops.flatMap(function(stop) {
			const at: [number, number] = [
				offsetOf(source, stop.at[0], stop.at[1]),
				offsetOf(source, stop.at[2], stop.at[3])
			];
			const value = (name: string, shown: string, turn: number): LiveValue => ({
				"line": stop.at[0],
				"name": name,
				"value": shown,
				"kind": "bind",
				"call": 0,
				"turns": [turn],
				"at": at
			});

			return stop.hits.flatMap((hit, turn) => [
				...hit.event === undefined
					? []
					: [
							value("during", hit.event, turn)
						],
				...hit.values.map(([name, shown]) => value(name, shown, turn))
			]);
		})
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { compiled } = await import("./page-module");
	const source = [
		"const names = [\"a\", \"b\", \"c\"];",
		"",
		"for (const name of names) {",
		"\tconst shout = name.toUpperCase();",
		"\tglobalThis.said = shout;",
		"}"
	].join("\n");
	const { code } = await compiled(source, "src/main.ts", "test-", [5]);
	const told = new Promise<RecordedStop[]>(function(resolve) {
		const off = onStops("test-", function(stops) {
			off();
			resolve(stops);
		});
	});

	await import("data:text/javascript," + encodeURIComponent(code));

	const stops = await told;

	assert.equal(stops.length, 1);
	assert.deepEqual(stops[0].hits.map((hit) => hit.values.find(([name]) => name === "shout")), [
		["shout", "\"A\""],
		["shout", "\"B\""],
		["shout", "\"C\""]
	]);

	const { values } = stopsValues("/workspace/src/main.ts", source, stops);
	const shouts = values.filter((value) => value.name === "shout");

	assert.deepEqual(shouts.map((value) => [value.line, value.turns, value.value]), [
		[
			4,
			[0],
			"\"A\""
		],
		[
			4,
			[1],
			"\"B\""
		],
		[
			4,
			[2],
			"\"C\""
		]
	]);
	assert.equal(source.slice(...shouts[0].at), "globalThis.said = shout;");
}
