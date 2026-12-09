import type { Here, Visible } from "@brianjenkins94/tsval";
import type { Policy } from "@brianjenkins94/util/silo/policy";
import type { Answered, Verdict } from "../capabilities/gate";

// The word the debugger and the worker of the program it runs share: [0] is what's asked, [1] its argument. What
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

const RESUMING = new Set([
	CONTINUE,
	STEP_OVER,
	STEP_INTO,
	STEP_OUT,
	STEP_BACK,
	DECIDE
]);

// After the word, the length of the policy an answer changed, what decided the call, and the policy's text: the run's from
// then on.
const POLICY_LENGTH = 2;
const DECIDED = 3;
const POLICY_AT = 4 * Int32Array.BYTES_PER_ELEMENT;

export const CONTROL_BYTES = POLICY_AT + 64 * 1024;

const VERDICTS: Verdict[] = ["allow", "skip", "deny"];

const DECISIONS: Answered["decided"][] = ["once", "always", "refused", "policy"];

// The debugger's side of an answer: how the call goes, and the policy from now on, if the answer changed it.
export function decide(word: Int32Array, verdict: Verdict, policy?: Policy, decided: Answered["decided"] = verdict === "allow"
	? "once"
	: "refused"): void {
	const text = new TextEncoder().encode(policy === undefined
		? ""
		: JSON.stringify(policy));
	const bytes = new Uint8Array(word.buffer, POLICY_AT);

	if (text.length > bytes.length) {
		throw new Error("The policy is too long to hand the run.");
	}

	bytes.set(text);
	Atomics.store(word, POLICY_LENGTH, text.length);
	Atomics.store(word, 1, VERDICTS.indexOf(verdict));
	Atomics.store(word, DECIDED, DECISIONS.indexOf(decided));
	Atomics.store(word, 0, DECIDE);
	Atomics.notify(word, 0);
}

// The worker's side: what the debugger said.
export function decided(word: Int32Array): Answered & { "policy"?: Policy } {
	const length = Atomics.load(word, POLICY_LENGTH);
	const policy = length === 0
		? undefined
		: JSON.parse(new TextDecoder().decode(new Uint8Array(word.buffer, POLICY_AT, length).slice())) as Policy;

	return {
		"verdict": VERDICTS[Atomics.load(word, 1)],
		"decided": DECISIONS[Atomics.load(word, DECIDED)],
		...policy === undefined
			? {}
			: { "policy": policy }
	};
}

// A scope and a variable, as the debug protocol has them for the Variables view. A reference lists what's under it.
export interface Scope { "name": string; "variablesReference": number; "expensive": boolean }

export interface Variable { "name": string; "value": string; "variablesReference": number }

export type Answer = Scope[] | Variable[] | { "failed": string };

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
// Module, and Event loop, the run's timers still to fire, if there are any; then what's under a reference, each object a
// reference of its own. A reference lasts as long as the stop.
export function pause(word: Int32Array, here: Pick<Here, "visible" | "waits">, answer: (answered: Answer) => void): number {
	const listed: (() => [string, unknown][])[] = [];
	const variablesOf = (entries: [string, unknown][]): Variable[] => entries.map(([name, value]) => ({
		"name": name,
		"value": shown(value),
		"variablesReference": isObject(value)
			? listed.push(() => Object.entries(value))
			: 0
	}));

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
									"variablesReference": listed.push(() => local),
									"expensive": false
								}
							]
						: [],
					{
						"name": "Module",
						"variablesReference": listed.push(() => scopes.at(-1)),
						"expensive": false
					},
					...waits.length > 0
						? [
								{
									"name": "Event loop",
									"variablesReference": listed.push(() => waits.map((wait) => [`${wait.kind} ${wait.delay}ms`, wait.callback])),
									"expensive": false
								}
							]
						: []
				]);
			} else {
				answer(variablesOf(listed[Atomics.load(word, 1) - 1]()));
			}
		} catch (error) {
			answer({ "failed": (error as Error).message });
		}

		// (unless it was resumed while answering)
		Atomics.compareExchange(word, 0, asked, WAITING);
	}
}
