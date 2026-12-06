import type { Visible } from "@brianjenkins94/tsval";

// The word the debugger and the worker of the program it runs share: [0] is what's asked, [1] its argument. What
// resumes the program: Continue, or a step, back as well as forward. Pause is asked while it runs, and read as each
// statement starts.
export const WAITING = 0;
export const CONTINUE = 1;
export const SCOPES = 2;
export const VARIABLES = 3;
export const STEP_OVER = 4;
export const STEP_INTO = 5;
export const STEP_OUT = 6;
export const PAUSE = 7;
export const STEP_BACK = 8;

const RESUMING = new Set([
	CONTINUE,
	STEP_OVER,
	STEP_INTO,
	STEP_OUT,
	STEP_BACK
]);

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
// caller sees (`visible`, by the call's index), as scopes, Local (every scope inside its module, the nearest binding of
// each name) and Module, then what's under a reference, each object a reference of its own. A reference lasts as long
// as the stop.
export function pause(word: Int32Array, visible: (call: number) => Visible, answer: (answered: Answer) => void): number {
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
				const scopes = visible(Atomics.load(word, 1));
				const local = nearest(scopes.slice(0, -1));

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
					}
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
