import type { Here, Visible } from "@brianjenkins94/tsval";
import type { Policy } from "@brianjenkins94/util/silo/policy";
import type { Answered, Verdict } from "./gate";
import { isEntry } from "@brianjenkins94/util/env";

// The words the debugger says to the worker of the program it runs: [0] is what's asked, [1] its argument. What
// resumes the program: Continue, or a step, back as well as forward, or at a call's stop, the answer (D-16). Pause is
// asked while it runs, and read as each statement starts.
export const WAITING = 0;
export const CONTINUE = 1;
export const SCOPES = 2;
export const VARIABLES = 3;
export const STEP_OVER = 4;
export const STEP_INTO = 5;
export const STEP_OUT = 6;
export const PAUSE = 7;
export const STEP_BACK = 8;
export const DECIDE = 9;
export const EVALUATE = 10;

const RESUMING = new Set([
	CONTINUE,
	STEP_OVER,
	STEP_INTO,
	STEP_OUT,
	STEP_BACK,
	DECIDE
]);

// After the word, the length of what comes with an answer, what decided the call, and the text of what comes with it: the
// policy, the run's from then on, if the answer changed it, and the value the call's given, if it is. Or the expression
// asked about.
const WITH_LENGTH = 2;
const DECIDED = 3;
const WITH_AT = 4 * Int32Array.BYTES_PER_ELEMENT;

// The breakpoints, as they were last set while the program runs, are in memory of their own, so neither waits on the other:
// how many times they were set (odd while they're being written), the length of their text, and the text.
const SET = 0;
const BREAKS_LENGTH = 1;
const BREAKS_AT = 2 * Int32Array.BYTES_PER_ELEMENT;

// Each grows to what it's handed. (what it may grow to is only address space until it does)
const GROWS = { "maxByteLength": 64 * 1024 * 1024 };

// The words as the page has them, and as the run does, which shares them with its host.
export const pageWords = (): Int32Array => new Int32Array(new ArrayBuffer(WITH_AT, GROWS));

export const sharedWords = (): Int32Array<SharedArrayBuffer> => new Int32Array(new SharedArrayBuffer(WITH_AT, GROWS));

function growTo(words: Int32Array, bytes: number): void {
	const { buffer } = words;
	const size = Math.ceil(bytes / Int32Array.BYTES_PER_ELEMENT) * Int32Array.BYTES_PER_ELEMENT;

	if (size <= buffer.byteLength) {
		return;
	}

	if (buffer instanceof ArrayBuffer) {
		buffer.resize(size);
	} else {
		buffer.grow(size);
	}
}

// Where a run stops: on a line (from 0), if its condition holds there, once it's been reached as often as `hits` says
// (`5` or more, `== 5`, `% 5`), or, with a message to log, only to log it.
export interface Breakpoint { "line": number; "condition"?: string; "hits"?: string; "log"?: string }

// (by file; and where the program throws: anything, or only what no `catch` takes)
export interface Breakpoints { "files": Record<string, Breakpoint[]>; "thrown"?: "all" | "uncaught" }

const HITS = /^\s*(>=?|<=?|={1,3}|%)?\s*(\d+)\s*$/u;

// Whether a breakpoint reached this many times stops, as its `hits` says.
export function hitsMet(hits: string, count: number): boolean {
	const [, how = ">=", number] = HITS.exec(hits) ?? [];
	const wanted = Number(number);

	switch (how) {
		case ">": return count > wanted;
		case ">=": return count >= wanted;
		case "<": return count < wanted;
		case "<=": return count <= wanted;
		case "%": return count % wanted === 0;
		default: return count === wanted;
	}
}

export function isHits(hits: string): boolean {
	return HITS.test(hits);
}

export function setBreaks(words: Int32Array, breakpoints: Breakpoints): void {
	const text = new TextEncoder().encode(JSON.stringify(breakpoints));

	growTo(words, BREAKS_AT + text.length);
	Atomics.add(words, SET, 1);
	new Uint8Array(words.buffer, BREAKS_AT).set(text);
	words[BREAKS_LENGTH] = text.length;
	Atomics.add(words, SET, 1);
}

// The worker's side: the breakpoints, if they've been set since `seen`, and what's seen then.
export function breaksSince(words: Int32Array, seen: number): { "seen": number; "breakpoints": Breakpoints } | undefined {
	const now = Atomics.load(words, SET);

	if (now === seen || now % 2 === 1) {
		return undefined;
	}

	const text = new TextDecoder().decode(new Uint8Array(words.buffer, BREAKS_AT, words[BREAKS_LENGTH]).slice());

	// (set again as it was read: the next statement reads it)
	return Atomics.load(words, SET) === now
		? { "seen": now, "breakpoints": JSON.parse(text) as Breakpoints }
		: undefined;
}

// The debugger's words as a message to the run's host carries them: the page's memory isn't the run's (D-51).
export function told(word: Int32Array): Int32Array {
	return word.slice(0, (WITH_AT / Int32Array.BYTES_PER_ELEMENT) + Math.ceil(word[WITH_LENGTH] / Int32Array.BYTES_PER_ELEMENT));
}

// The host's side: the words handed on to the run. (the word last: the worker reads the rest as it wakes)
export function handOn(words: Int32Array, to: Int32Array): void {
	growTo(words, to.byteLength);
	words.set(to.subarray(1), 1);
	Atomics.store(words, 0, to[0]);
	Atomics.notify(words, 0);
}

const VERDICTS: Verdict[] = ["allow", "skip", "deny", "give"];

interface With { "policy"?: Policy; "value"?: unknown }

function put(word: Int32Array, text: string): void {
	const encoded = new TextEncoder().encode(text);

	growTo(word, WITH_AT + encoded.length);
	new Uint8Array(word.buffer, WITH_AT).set(encoded);
	word[WITH_LENGTH] = encoded.length;
}

function got(word: Int32Array): string {
	return new TextDecoder().decode(new Uint8Array(word.buffer, WITH_AT, Atomics.load(word, WITH_LENGTH)).slice());
}

// The debugger's side of an expression asked about, put before the word that asks it.
export function putExpression(word: Int32Array, expression: string): void {
	put(word, expression);
}

const DECISIONS: Answered["decided"][] = ["once", "always", "refused", "policy"];

// The debugger's side of an answer: how the call goes, and what comes with it.
export function decide(word: Int32Array, verdict: Verdict, given: With = {}, decided: Answered["decided"] = verdict === "allow"
	? "once"
	: "refused"): void {
	put(word, JSON.stringify(given));
	word[1] = VERDICTS.indexOf(verdict);
	word[DECIDED] = DECISIONS.indexOf(decided);
	word[0] = DECIDE;
}

// The worker's side: what the debugger said.
export function decided(word: Int32Array): Answered & { "policy"?: Policy } {
	return {
		...JSON.parse(got(word)) as With,
		"verdict": VERDICTS[Atomics.load(word, 1)],
		"decided": DECISIONS[Atomics.load(word, DECIDED)]
	};
}

// A scope and a variable, as the debug protocol has them for the Variables view. A reference lists what's under it.
export interface Scope { "name": string; "variablesReference": number; "expensive": boolean }

// (`evaluateName` is the expression that is the variable, where there's one: what VS Code watches, copies and sets it by)
export interface Variable { "name": string; "value": string; "variablesReference": number; "evaluateName"?: string }

export interface Evaluated { "result": string; "variablesReference": number }

export type Answer = Scope[] | Variable[] | Evaluated | { "failed": string };

function isObject(value: unknown): value is object {
	return typeof value === "object" && value !== null;
}

// A value as the Variables view and the Margin show it: a string quoted, a function by its name, an object by its kind.
export function shown(value: unknown): string {
	if (typeof value === "string") {
		return JSON.stringify(value);
	}

	if (typeof value === "function") {
		return `ƒ ${value.name}`;
	}

	if (typeof value === "bigint") {
		return `${value}n`;
	}

	if (Array.isArray(value)) {
		return `Array(${value.length})`;
	}

	if (isObject(value)) {
		return (Object.getPrototypeOf(value) as { "constructor"?: { "name": string } } | null)?.constructor?.name ?? "Object";
	}

	return String(value);
}

function memberOf(object: string, name: string, isArray: boolean): string {
	if (isArray && /^\d+$/u.test(name)) {
		return `${object}[${name}]`;
	}

	return /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(name)
		? `${object}.${name}`
		: `${object}[${JSON.stringify(name)}]`;
}

// Each name once, the nearest scope's: as the program reads it.
function nearest(scopes: Visible): [string, unknown][] {
	const seen = new Set<string>();

	return scopes.flat().filter(function([name]) {
		if (seen.has(name)) {
			return false;
		}

		seen.add(name);

		return true;
	});
}

// The program, stopped, waits until it's resumed, says how, and meanwhile answers what the debugger asks: what it or a
// caller sees (by the call's index), as scopes, Local (every scope inside its module, the nearest binding of each name),
// Module, and Event loop, the run's timers still to fire, if there are any; what's under a reference, each object a
// reference of its own; and what an expression is worth in a call. A reference lasts as long as the stop.
export function pause(word: Int32Array, here: Pick<Here, "visible" | "waits" | "evaluate">, answer: (answered: Answer) => void): number {
	// (each with the expression each of its names is, if they're any)
	const listed: { "entries": () => [string, unknown][]; "named"?: (name: string) => string }[] = [];
	const referenceOf = (value: unknown, expression: string | undefined): number => (isObject(value)
		? listed.push({
				"entries": () => Object.entries(value),
				...expression === undefined
					? {}
					: { "named": (name) => memberOf(expression, name, Array.isArray(value)) }
			})
		: 0);
	const variablesOf = ({ entries, named }: typeof listed[number]): Variable[] => entries().map(([name, value]) => {
		const expression = named?.(name);

		return {
			"name": name,
			"value": shown(value),
			"variablesReference": referenceOf(value, expression),
			...expression === undefined
				? {}
				: { "evaluateName": expression }
		};
	});
	const itself = (name: string): string => name;

	for (;;) {
		Atomics.wait(word, 0, WAITING);

		const asked = Atomics.load(word, 0);

		if (RESUMING.has(asked)) {
			return asked;
		}

		try {
			if (asked === SCOPES) {
				const scopes = here.visible(Atomics.load(word, 1));
				const local = nearest(scopes.slice(0, -1));
				const waits = here.waits();

				answer([
					...local.length > 0
						? [
								{
									"name": "Local",
									"variablesReference": listed.push({ "entries": () => local, "named": itself }),
									"expensive": false
								}
							]
						: [],
					{
						"name": "Module",
						"variablesReference": listed.push({ "entries": () => scopes.at(-1), "named": itself }),
						"expensive": false
					},
					...waits.length > 0
						? [
								{
									"name": "Event loop",
									"variablesReference": listed.push({ "entries": () => waits.map((wait) => [`${wait.kind} ${wait.delay}ms`, wait.callback]) }),
									"expensive": false
								}
							]
						: []
				]);
			} else if (asked === EVALUATE) {
				const expression = got(word);
				const value = here.evaluate(expression, Atomics.load(word, 1));

				answer({ "result": shown(value), "variablesReference": referenceOf(value, `(${expression})`) });
			} else {
				answer(variablesOf(listed[Atomics.load(word, 1) - 1]));
			}
		} catch (error) {
			answer({
				"failed": error instanceof Error
					? `${error.name}: ${error.message}`
					: shown(error)
			});
		}

		// (unless it was resumed while answering)
		Atomics.compareExchange(word, 0, asked, WAITING);
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const long = "é".repeat(1024 * 1024);
	const page = pageWords();
	const run = sharedWords();
	const breaks = sharedWords();

	// A run is handed an answer, and its breakpoints, of any length.
	decide(page, "give", { "value": long }, "once");
	handOn(run, told(page));
	assert.deepEqual(decided(run), { "value": long, "verdict": "give", "decided": "once" });

	setBreaks(breaks, { "files": { "/workspace/a.ts": [{ "line": 1, "log": long }] } });
	assert.equal(breaksSince(breaks, 0)?.breakpoints.files["/workspace/a.ts"][0].log, long);

	// (one shorter than the last is itself)
	decide(page, "deny");
	handOn(run, told(page));
	assert.deepEqual(decided(run), { "verdict": "deny", "decided": "refused" });
}
