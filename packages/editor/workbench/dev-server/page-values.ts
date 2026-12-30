import type { ValuesEvent } from "@brianjenkins94/editor-api";
import type * as vscodeApi from "vscode";
import type { PageValues } from "../../shared/coverage";
import type { RecordedStop } from "./page-stops";
import { isEntry } from "@brianjenkins94/util/env";
import { onLoaded, onValues } from "../../shared/coverage";
import { onStops, stopsValues } from "./page-stops";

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

// Each file of the workspace's, under `root`, as the Margin shows it, each time a page of one server's, whose realms' names
// start with `tag`, tells more of it: `sourceOf` is its text and version now, and what another version told isn't shown. Only
// the files in an editor on screen are told, as the Margin is beside no other.
export function watchPageValues({ window }: Pick<typeof vscodeApi, "window">, tag: string, root: string, sourceOf: (file: string) => { "version": string; "source": string } | undefined | Promise<{ "version": string; "source": string }>, show: (event: ValuesEvent) => void): () => void {
	const stopped = new Map<string, RecordedStop[]>();
	const seen = new Map<string, PageValues>();

	async function tell(file: string): Promise<void> {
		const { version, source } = await sourceOf(file) ?? {};
		const ran = (stopped.get(file) ?? []).filter((stop) => stop.version === version);
		const values = seen.get(file);

		if (version !== undefined && (ran.length > 0 || values?.version === version)) {
			show(pageValues(`${root}/${file}`, source, values?.version === version
				? values
				: { "calls": [], "values": [] }, ran));
		}
	}

	const unstopped = onStops(tag, function(stops) {
		for (const file of new Set(stops.map((stop) => stop.file))) {
			stopped.set(file, stops.filter((stop) => stop.file === file));
			void tell(file);
		}
	});
	const values = onValues(tag, () => window.visibleTextEditors.map(({ document }) => document.uri.path).filter((path) => path.startsWith(root + "/")).map((path) => path.slice(root.length + 1)), function(told) {
		seen.set(told.file, told);
		void tell(told.file);
	});
	const unshown = window.onDidChangeVisibleTextEditors(values.reshown);

	return function() {
		unstopped();
		unshown.dispose();
		values.stop();
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { setTimeout } = await import("node:timers/promises");
	const { Worker } = await import("node:worker_threads");
	const { compiled } = await import("./page-module");

	async function valuesOf(text: string): Promise<string[]> {
		const { code } = await compiled(text, "src/main.ts", "values-");
		const told = new Promise<PageValues>(function(resolve) {
			const { stop } = onValues("values-", () => ["src/main.ts"], function(values) {
				// (told as it's shown, its code still to run)
				if (values.values.length > 0) {
					stop();
					resolve(values);
				}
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

	// A file off screen is told by name alone, and what it had made is told as it's shown.
	const { "code": unseen } = await compiled("const made = 1;", "src/unseen.ts", "unseen-");
	const heard: string[] = [];
	let onScreen: string[] = [];
	const { reshown, stop } = onValues("unseen-", () => onScreen, function({ file, values }) {
		heard.push(...values.map(({ name, value }) => `${file} ${name} = ${value}`));
	});
	const loaded = new Promise<string[]>(function(resolve) {
		const off = onLoaded("unseen-", function(files) {
			if (files.length > 0) {
				off();
				resolve(files);
			}
		});
	});

	// (a realm of its own, open as a page is)
	const worker = new Worker(`${unseen}\nsetInterval(() => undefined, 1000);`, { "eval": true });

	assert.deepEqual(await loaded, ["src/unseen.ts"]);
	assert.deepEqual(heard, []);
	onScreen = ["src/unseen.ts"];
	reshown();

	while (heard.length === 0) {
		await setTimeout(10);
	}

	assert.deepEqual(heard, ["src/unseen.ts made = 1"]);
	stop();
	await worker.terminate();
}
