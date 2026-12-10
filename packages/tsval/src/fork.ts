import type { Task } from "./machine";
import { CLASSES, CLOSURES, Imported, Scope } from "./bindings";
import { Module } from "./module";

// An object as a fork keeps it: what it inherits from, its own properties, and a Map's or Set's entries.
interface Kept { "prototype": object | null; "properties": PropertyDescriptorMap; "entries"?: [unknown, unknown][] }

// What the program's own objects inherit from, as the language and tsval make them: what inherits from one of these, or
// from one of the program's own, is the program's. These themselves aren't.
const ORDINARY = new Set<object | null>([
	null,
	Object.prototype,
	Array.prototype,
	Map.prototype,
	Set.prototype,
	Scope.prototype,
	Module.prototype,
	Imported.prototype
]);

function entriesOf(value: object): [unknown, unknown][] | undefined {
	if (value instanceof Map) {
		return [...value] as [unknown, unknown][];
	}

	return value instanceof Set
		? [...value].map((each) => [each, each] as [unknown, unknown])
		: undefined;
}

// (a program function or class is the program's, as are its own properties)
function owned(value: unknown, host: WeakSet<object>): value is object {
	if ((typeof value !== "object" && typeof value !== "function") || value === null || host.has(value) || ORDINARY.has(value)) {
		return false;
	}

	if (CLOSURES.has(value) || CLASSES.has(value)) {
		return true;
	}

	// (a class's prototype is its class's: a host's, as TypeScript's nodes' or Date's are, is the host's)
	const made = Object.getOwnPropertyDescriptor(value, "constructor")?.value as unknown;

	if (typeof made === "function" && (made as { "prototype"?: unknown }).prototype === value) {
		return CLOSURES.has(made) || CLASSES.has(made);
	}

	const prototype = Object.getPrototypeOf(value) as object | null;

	return typeof value === "object" && (ORDINARY.has(prototype) || owned(prototype, host));
}

// What a fork keeps of the machine that isn't an object: the task it was taken in, the random generator's seed, the
// clock, and how many timers had been set.
export interface ForkState { "task": Task; "seed": number; "clock": number; "timed": number }

// The program as it was at a stop, so a step back can put it back (D-8): each object it reaches from its roots, as it
// was. What the host gave the run isn't the program's, so it isn't kept, nor what's reached only through it.
export class Fork {
	public readonly state: ForkState;
	private readonly kept = new Map<object, Kept>();

	public constructor(state: ForkState, roots: unknown[], host: WeakSet<object>) {
		this.state = state;

		const pending = [...roots];

		while (pending.length > 0) {
			const value = pending.pop();

			if (owned(value, host) && !this.kept.has(value)) {
				const properties = Object.getOwnPropertyDescriptors(value) as Record<PropertyKey, PropertyDescriptor>;
				const entries = entriesOf(value);
				const prototype = Object.getPrototypeOf(value) as object | null;

				this.kept.set(value, { "prototype": prototype, "properties": properties, "entries": entries });
				pending.push(prototype, CLOSURES.get(value)?.scope, CLASSES.get(value)?.scope, ...(entries ?? []).flat());

				// (a property's value, or its getter and setter)
				for (const key of Reflect.ownKeys(properties)) {
					pending.push(...Object.values(properties[key]));
				}
			}
		}
	}

	// Each object it kept gets back what it held, in place, so what holds it still holds the same one.
	public restore(): void {
		for (const [object, { prototype, properties, entries }] of this.kept) {
			for (const key of Reflect.ownKeys(object)) {
				if (Object.getOwnPropertyDescriptor(object, key).configurable) {
					Reflect.deleteProperty(object, key);
				}
			}

			Object.defineProperties(object, properties);

			if (Object.getPrototypeOf(object) !== prototype) {
				Object.setPrototypeOf(object, prototype);
			}

			if (object instanceof Map) {
				object.clear();

				for (const [key, value] of entries) {
					object.set(key, value);
				}
			} else if (object instanceof Set) {
				object.clear();

				for (const [value] of entries) {
					object.add(value);
				}
			}
		}
	}
}
