import type { LiveCall, LiveValue, ValuesEvent } from "@brianjenkins94/editor-api";
import type { RecordedStop } from "./page-stops";
import { isEntry } from "@brianjenkins94/util/env";
import { CHANNEL } from "../../shared/coverage";
import { stopsValues } from "./page-stops";

// What a page's module has seen lately, as its realm tells it (shared/values-realm.ts): the last calls of each of its
// functions, with the last values of each place in them.
export interface PageValues { "file": string; "version": string; "calls": LiveCall[]; "values": LiveValue[] }

interface Told extends PageValues { "answer": "values"; "realm": string }

// Each module's values, as a realm whose name starts with `tag` tells them.
export function onValues(tag: string, listener: (values: PageValues) => void): () => void {
	const channel = new BroadcastChannel(CHANNEL);

	channel.addEventListener("message", function(event: MessageEvent<Told>) {
		const { answer, realm, ...values } = event.data;

		if (answer === "values" && realm.startsWith(tag)) {
			listener(values);
		}
	});

	return function() {
		channel.close();
	};
}

// A file as the Margin shows it, in place of what it showed before: its values, and on a breakpoint's line what was in scope
// there instead (F-60).
export function pageValues(file: string, source: string, { calls, values }: Pick<PageValues, "calls" | "values">, stops: RecordedStop[]): ValuesEvent {
	const stopped = stopsValues(file, source, stops);
	const lines = new Set(stopped.values.map((value) => value.line));

	return {
		...stopped,
		"calls": calls,
		"values": [
			...values.filter((value) => !lines.has(value.line)),
			...stopped.values
		]
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { compiled } = await import("./page-module");

	async function valuesOf(text: string): Promise<string[]> {
		const { code } = await compiled(text, "src/main.ts", "values-");
		const told = new Promise<PageValues>(function(resolve) {
			const off = onValues("values-", function(values) {
				off();
				resolve(values);
			});
		});

		await import("data:text/javascript," + encodeURIComponent(code));

		const { values, calls } = await told;

		return values.map(({ name, value, kind, line, call, turns, at }) => {
			const of = calls.find((each) => each.id === call);

			assert.ok(text.slice(...at).length > 0);

			return `${String(line)} ${of === undefined ? "" : `${of.name}#${String(calls.filter((each) => each.name === of.name).indexOf(of))} `}${turns.length === 0 ? "" : `[${turns.join(".")}] `}${kind === "bind" ? `${name} = ` : `${name} `}${value}`;
		});
	}

	// What's declared, assigned, passed and returned, and the way each branch went, in its call and its turn.
	assert.deepEqual(await valuesOf([
		"const names = [\"ann\", \"bo\"];",
		"let said = 0;",
		"function greet({ name }: { name: string }, loud = false) {",
		"\tif (loud) {",
		"\t\treturn name.toUpperCase();",
		"\t}",
		"\treturn name.length > 2 ? name : \"\";",
		"}",
		"outer: for (const name of names) {",
		"\tfor (let index = 0; index < 5; index += 1) {",
		"\t\tif (index === 1) continue outer;",
		"\t\tsaid++;",
		"\t}",
		"}",
		"const twice = (value: number) => value * 2;",
		"greet({ name: \"ann\" });",
		"greet({ name: \"bo\" }, true);",
		"said = await Promise.resolve(twice(said));"
	].join("\n")), [
		"0 names = Array(2)",
		"1 said = 0",
		"8 [0] name = \"ann\"",
		"9 [0] index = 0",
		"9 [0.0] index = 0",
		"10 [0.0] if 1",
		"11 [0.0] said = 1",
		"9 [0.1] index = 1",
		"10 [0.1] if 0",
		"8 [1] name = \"bo\"",
		"9 [1] index = 0",
		"9 [1.0] index = 0",
		"10 [1.0] if 1",
		"11 [1.0] said = 2",
		"9 [1.1] index = 1",
		"10 [1.1] if 0",
		"2 greet#0 name = \"ann\"",
		"2 greet#0 loud = false",
		"3 greet#0 if 1",
		"6 greet#0 ? 0",
		"6 greet#0 return \"ann\"",
		"2 greet#1 name = \"bo\"",
		"2 greet#1 loud = true",
		"3 greet#1 if 0",
		"4 greet#1 return \"BO\"",
		"14 twice#0 value = 2",
		"14 twice#0 return 4",
		"17 said = 4"
	]);

	// Code does as it did: a function keeps the name it's given, a loop's body may declare its turn's name again, and an
	// assignment's pattern is still one.
	assert.deepEqual((await valuesOf([
		"const named = () => undefined;",
		"let first: number, second: number;",
		"[first = 1, second] = [undefined, 2];",
		"for (const each of [1]) { const each = 5; globalThis.told = each; }",
		"class Counter { count = 0; constructor(public by: number) { this.count += by; } }",
		"function* steps() { \"use strict\"; const got: number = yield 1; return got; }",
		"const going = steps(); going.next();",
		"const done = [named.name, first + second, globalThis.told, new Counter(3).count, going.next(4).value].join();"
	].join("\n"))).at(-1), "7 done = \"named,3,5,3,4\"");

	// A function called often keeps its last calls, and says no more than those of the rest.
	const often = await valuesOf("function add(one: number) { return one + 1; }\nfor (let turn = 0; turn < 100000; turn += 1) { add(turn); }");

	assert.equal(often.filter((each) => each.startsWith("0 ")).length, 20);
}
