import type { Here, Visible } from "@brianjenkins94/tsval";
import type { Policy } from "@brianjenkins94/util/silo/policy";
import type { Answered, Verdict } from "../capabilities/gate";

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

// Then the breakpoints, as they were last set while the program runs: how many times they were (odd while they're being
// written), the length of their text, and the text. Apart from the word, so neither waits on the other.
const BREAKS_AT = WITH_AT + 64 * 1024;
const BREAKS = BREAKS_AT / Int32Array.BYTES_PER_ELEMENT;
const BREAKS_TEXT_AT = BREAKS_AT + 2 * Int32Array.BYTES_PER_ELEMENT;

export const CONTROL_BYTES = BREAKS_TEXT_AT + 64 * 1024;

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

export function setBreaks(word: Int32Array, breakpoints: Breakpoints): void {
	const text = new TextEncoder().encode(JSON.stringify(breakpoints));
	const bytes = new Uint8Array(word.buffer, BREAKS_TEXT_AT);

	if (text.length > bytes.length) {
		throw new Error("There are too many breakpoints to hand the run.");
	}

	Atomics.add(word, BREAKS, 1);
	bytes.set(text);
	word[BREAKS + 1] = text.length;
	Atomics.add(word, BREAKS, 1);
}

// The worker's side: the breakpoints, if they've been set since `seen`, and what's seen then.
export function breaksSince(word: Int32Array, seen: number): { "seen": number; "breakpoints": Breakpoints } | undefined {
	const now = Atomics.load(word, BREAKS);

	if (now === seen || now % 2 === 1) {
		return undefined;
	}

	const text = new TextDecoder().decode(new Uint8Array(word.buffer, BREAKS_TEXT_AT, word[BREAKS + 1]).slice());

	// (set again as it was read: the next statement reads it)
	return Atomics.load(word, BREAKS) === now
		? { "seen": now, "breakpoints": JSON.parse(text) as Breakpoints }
		: undefined;
}

// The debugger's words as a message to the run's host carries them: the page's memory isn't the run's (D-51).
export function told(word: Int32Array): Int32Array {
	return word.slice(0, (WITH_AT / Int32Array.BYTES_PER_ELEMENT) + Math.ceil(word[WITH_LENGTH] / Int32Array.BYTES_PER_ELEMENT));
}

const VERDICTS: Verdict[] = ["allow", "skip", "deny", "give"];

interface With { "policy"?: Policy; "value"?: unknown }

function put(word: Int32Array, text: string, tooLong: string): void {
	const encoded = new TextEncoder().encode(text);
	const bytes = new Uint8Array(word.buffer, WITH_AT, BREAKS_AT - WITH_AT);

	if (encoded.length > bytes.length) {
		throw new Error(tooLong);
	}

	bytes.set(encoded);
	word[WITH_LENGTH] = encoded.length;
}

function got(word: Int32Array): string {
	return new TextDecoder().decode(new Uint8Array(word.buffer, WITH_AT, Atomics.load(word, WITH_LENGTH)).slice());
}

// The debugger's side of an expression asked about, put before the word that asks it.
export function putExpression(word: Int32Array, expression: string): void {
	put(word, expression, "The expression is too long to hand the run.");
}

const DECISIONS: Answered["decided"][] = ["once", "always", "refused", "policy"];

// The debugger's side of an answer: how the call goes, and what comes with it.
export function decide(word: Int32Array, verdict: Verdict, given: With = {}, decided: Answered["decided"] = verdict === "allow"
	? "once"
	: "refused"): void {
	put(word, JSON.stringify(given), "The answer is too long to hand the run.");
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
