import type { Without } from "@brianjenkins94/tsval";
import type { Step, Value } from "@brianjenkins94/util/jobs";
import type { Longest } from "../../run/trial";
import type { Ended } from "../../run/worker";
import { isEntry } from "@brianjenkins94/util/env";
import { longestOf, outcomesOf } from "../../run/trial";
import { blobOid } from "../../shared/blob-oid";

// eslint-disable-next-line ts/consistent-type-definitions -- an interface has no index signature, so isn't a value a step can keep
export type Part = { "start": [number, number]; "end": [number, number] };

// Statements nothing noticed gone together, the first the one the rest were only of use to; how many tests ran without
// them, and the test files that couldn't be tried.
export interface Unneeded { "parts": Part[]; "tests": number; "untried": string[] }

export type Trial = (test: string, without: Without[], longest: Longest, signal: AbortSignal) => Promise<Ended | undefined>;

// eslint-disable-next-line ts/consistent-type-definitions -- as Part is
type Whole = { "file": string; "ran": Part[]; "passed": string[]; "longest": { "ms": number; "statements"?: number }; "world": string };

const WHOLE_MS = 10_000;
// (its first run fetches its packages, so one that's slow is timed again with them here)
const FIRST_MS = 45_000;

// What leaving it out says nothing: what does nothing, and what's another file's to need.
const NOTHING = /^(?:;|debugger\b|export\b|import\b|(?:await\s+)?using\s)/u;

const BLOCK = /^(?:do|for|if|switch|try|while)\b/u;

const placeOf = ({ start }: Part): string => `${String(start[0])}:${String(start[1])}`;

const holds = (outer: Part, inner: Part): boolean => before(outer.start, inner.start) && before(inner.end, outer.end);

function before([line, character]: [number, number], [other, at]: [number, number]): boolean {
	return line < other || (line === other && character <= at);
}

// A function's last `return undefined;`, which lint asks for and which comes to what its end does: one in a block of the
// function's ends it early, so isn't.
function endsAnyway(lines: string[], part: Part, all: Part[]): boolean {
	const [within] = all.filter((each) => each !== part && holds(each, part)).toSorted((one, other) => (holds(one, other) ? 1 : -1));

	return /^return(?:\s+undefined)?;$/u.test(textOf(lines, part)) && (within === undefined || !BLOCK.test(textOf(lines, within)));
}

function textOf(lines: string[], { start, end }: Part): string {
	return start[0] === end[0]
		? lines[start[0]].slice(start[1], end[1])
		: [
				lines[start[0]].slice(start[1]),
				...lines.slice(start[0] + 1, end[0]),
				lines[end[0]].slice(0, end[1])
			].join("\n");
}

// What's declared at the top of the file around a line: an answer about a statement holds until this changes, or what
// else ran does, and what's found is tried again as the file is.
function declarationAt(lines: string[], line: number): string {
	const starts = (each: string): boolean => /^[^\s)\]}/*]/u.test(each);
	let from = line;
	let to = line + 1;

	while (from > 0 && !starts(lines[from])) {
		from -= 1;
	}

	while (to < lines.length && !starts(lines[to])) {
		to += 1;
	}

	return lines.slice(from, to).join("\n");
}

// What a person who leaves a statement in leaves: it, where it's written, until either changes.
export const leftAs = (lines: string[], part: Part): string => `${declarationAt(lines, part.start[0])}\n${textOf(lines, part)}`;

// The names a statement reads or sets, but for what it calls and what it asks of another.
function namesOf(text: string): Set<string> {
	return new Set([
		...text.replaceAll(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/gu, "").matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*\b(?!\s*\()/gu)
	].map(([name]) => name).filter((name) => !/^(?:await|break|case|const|continue|do|else|false|for|if|in|let|new|null|of|return|this|throw|true|try|typeof|undefined|var|void|while)$/u.test(name)));
}

// The statements a file's tests ran and that no test notices gone (F-227). Each is left out in turn, outermost first,
// and one nothing notices stays out while the rest are tried, so what only it used is found the next time round, until
// a round finds none.
export async function unneeded(path: string, source: string, tests: string[], step: Step["run"], trial: Trial, kept: (asked: string) => Promise<boolean>, tried: (done: number, of: number) => void = () => undefined): Promise<{ "found": Unneeded[]; "untried": string[] }> {
	const lines = source.split("\n");
	const wholes: Whole[] = [];
	const untried: string[] = [];

	// Which of what the test ran of the file could be left out, or nothing if it can't be tried: it doesn't pass that way,
	// or takes too long to run on a save.
	for (const test of tests) {
		const whole = await step(`whole ${test}`, undefined, async function(signal): Promise<Whole | null> {
			let began = performance.now();
			let ended = await trial(test, [], { "ms": FIRST_MS }, signal);

			if (ended !== undefined && performance.now() - began > WHOLE_MS) {
				began = performance.now();
				ended = await trial(test, [], { "ms": WHOLE_MS }, signal);
			}

			const longest = longestOf(performance.now() - began, ended);
			const covered = ended?.covered[path];
			const passed = [
				...outcomesOf(test, ended)
			].filter(([, passes]) => passes).map(([id]) => id);

			if (ended === undefined || "error" in ended || passed.length === 0 || (covered !== undefined && covered.source !== source)) {
				return null;
			}

			// (it ran the file once, and doesn't now)
			if (covered === undefined) {
				return {
					"file": test,
					"ran": [],
					"passed": passed,
					"longest": longest,
					"world": ""
				};
			}

			const inline = covered.statements.find((each) => textOf(lines, each).startsWith("if (isEntry(import.meta))"));
			const missed = covered.statements.filter(({ count }) => count === 0);

			return {
				"file": test,
				// (one with a part no test ran is another's to say: whether the tests are enough)
				"ran": covered.statements.filter((each) => each.count > 0 && !(inline !== undefined && holds(inline, each)) && !missed.some((part) => holds(each, part)) && !NOTHING.test(textOf(lines, each)) && !endsAnyway(lines, each, covered.statements)).map(({ start, end }) => ({ "start": start, "end": end })),
				"passed": passed,
				"longest": longest,
				"world": await blobOid(Object.entries(ended.covered).filter(([file]) => file !== path && !file.includes("/node_modules/")).map(([file, each]) => `${file}\n${each.source}`).toSorted().join("\n"))
			};
		});

		if (whole === null) {
			untried.push(test);
		} else {
			wholes.push(whole);
		}
	}

	const parts = [
		...new Map(wholes.flatMap(({ ran }) => ran).map((part) => [
			placeOf(part),
			part
		])).values()
	].toSorted((one, other) => one.start[0] - other.start[0] || one.start[1] - other.start[1]);

	const ranBy = (part: Part): Whole[] => wholes.filter(({ ran }) => ran.some((each) => placeOf(each) === placeOf(part)));

	async function noticed(by: Whole[], without: Part[], signal: AbortSignal): Promise<boolean> {
		for (const { file, passed, longest } of by) {
			const outcomes = outcomesOf(file, await trial(file, without.map(({ start }) => ({ "file": path, "line": start[0], "character": start[1] })), longest, signal));

			signal.throwIfAborted();

			if (passed.some((id) => outcomes.get(id) !== true)) {
				return true;
			}
		}

		return false;
	}

	// (each lot of what's gone, by the names they share)
	const lots: Part[][] = [];
	let trying = parts;

	for (let round = 0; trying.length > 0; round += 1) {
		const found: Part[] = [];

		for (const [at, part] of trying.entries()) {
			const gone = lots.flat();

			tried(at, trying.length);

			if (gone.some((each) => holds(each, part))) {
				continue;
			}

			const text = textOf(lines, part);
			const declaration = declarationAt(lines, part.start[0]);

			if (await kept(leftAs(lines, part))) {
				continue;
			}

			const by = ranBy(part);
			const needed = await step(`round ${String(round)}, ${placeOf(part)}`, [
				by.map(({ file, world }) => [file, world]),
				declaration,
				text,
				gone.map((each) => textOf(lines, each))
			], async (signal) => noticed(by, [...gone, part], signal));

			if (needed) {
				continue;
			}

			const names = namesOf(text);
			const sharing = lots.filter((lot) => lot.some((each) => [
				...namesOf(textOf(lines, each))
			].some((name) => names.has(name))));

			// (what's inside it goes with it)
			const joined = sharing.flat().filter((each) => !holds(part, each));

			for (const lot of sharing) {
				lots.splice(lots.indexOf(lot), 1);
			}

			lots.push([...joined, part]);
			found.push(part);
		}

		const freed = new Set(found.flatMap((part) => [
			...namesOf(textOf(lines, part))
		]));

		trying = parts.filter((part) => [
			...namesOf(textOf(lines, part))
		].some((name) => freed.has(name)));
	}

	const answer: Unneeded[] = [];

	for (const lot of lots) {
		const by = wholes.filter((whole) => lot.some((part) => ranBy(part).includes(whole)));

		if (!await step(`lot ${placeOf(lot[0])}`, undefined, async (signal) => noticed(by, lot, signal))) {
			answer.push({
				"parts": lot,
				"tests": new Set(by.flatMap(({ passed }) => passed)).size,
				"untried": untried
			});
		}
	}

	return { "found": answer, "untried": untried };
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const source = [
		"export function add(one, other) {",
		"\tconst began = now();",
		"\tconst took = now() - began;",
		"\tnote(took);",
		"\tif (one > 9) {",
		"\t\tthrow new Error(\"big\");",
		"\t}",
		"\treturn one + other;",
		"}",
		"function note() {",
		"\treturn undefined;",
		"}"
	];
	const statements = [1, 2, 3, 4, 5, 7, 10].map((line) => ({
		"start": [line, source[line].lastIndexOf("\t") + 1],
		"end": line === 4
			? [6, 2]
			: [line, source[line].length],
		"count": line === 5
			? 0
			: 1
	}));
	const asked = new Map<string, unknown>();
	const tried: number[][] = [];

	// (a step answered by what it's asked, as a job's is)
	async function step<T extends Value>(_name: string, about: Value | undefined, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
		const key = about === undefined
			? undefined
			: JSON.stringify(about);

		if (key === undefined || !asked.has(key)) {
			const answer = await run(new AbortController().signal);

			if (key === undefined) {
				return answer;
			}

			asked.set(key, answer);
		}

		return asked.get(key) as T;
	}

	// (as it runs: what reads a name throws once the line that declares it is gone, and only the sum is checked)
	async function trial(_test: string, without: Without[]): Promise<Ended> {
		const gone = without.map(({ line }) => line);
		const passes = !gone.includes(7) && !(gone.includes(1) && !gone.includes(2)) && !(gone.includes(2) && !gone.includes(3));

		tried.push(gone);

		return Promise.resolve({
			"covered": {
				"/workspace/add.ts": {
					"source": source.join("\n"),
					"statements": statements
				}
			},
			"tests": [
				{
					"titles": ["adds"],
					"outcome": passes ? "pass" : "fail",
					"ms": 1
				}
			]
		} as unknown as Ended);
	}

	const found = async (keep = false) => (await unneeded("/workspace/add.ts", source.join("\n"), ["add.test.ts"], step, trial, async () => Promise.resolve(keep))).found;

	// What nothing notices gone frees what only it used, all one lot, and what the tests notice isn't in it, nor what they
	// only partly ran, nor a function's last `return undefined;`.
	assert.deepEqual((await found()).map(({ parts, tests }) => [
		parts.map(({ start }) => start[0]),
		tests
	]), [
		[
			[3, 2, 1],
			1
		]
	]);

	// Asked again as it was, only the whole and what's found are run again.
	tried.length = 0;
	assert.equal((await found()).length, 1);
	assert.deepEqual(tried, [
		[],
		[3, 2, 1]
	]);

	// What a person keeps isn't tried.
	assert.deepEqual(await found(true), []);
}
