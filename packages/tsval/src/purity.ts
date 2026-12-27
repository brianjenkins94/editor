import type { Machine } from "./machine";

// What a host call is to purity (D-12), by function: pre-cut's lists, from the host's built-ins, as tsval runs a program
// on them.

// The language's built-ins, which the program's global object holds (Machine) and whose functions' effects tsval knows:
// what isn't one of them, the run's effects or the clock is code it can't see into.
export const BUILT_IN_GLOBALS = [
	"AggregateError",
	"Array",
	"ArrayBuffer",
	"Atomics",
	"BigInt",
	"BigInt64Array",
	"BigUint64Array",
	"Boolean",
	"DataView",
	"Date",
	"Error",
	"EvalError",
	"FinalizationRegistry",
	"Float32Array",
	"Float64Array",
	"Function",
	"Int16Array",
	"Int32Array",
	"Int8Array",
	"Intl",
	"JSON",
	"Map",
	"Math",
	"Number",
	"Object",
	"Promise",
	"Proxy",
	"RangeError",
	"ReferenceError",
	"Reflect",
	"RegExp",
	"Set",
	"SharedArrayBuffer",
	"String",
	"Symbol",
	"SyntaxError",
	"TypeError",
	"URIError",
	"Uint16Array",
	"Uint32Array",
	"Uint8Array",
	"Uint8ClampedArray",
	"WeakMap",
	"WeakRef",
	"WeakSet",
	"decodeURI",
	"decodeURIComponent",
	"encodeURI",
	"encodeURIComponent",
	"eval",
	"isFinite",
	"isNaN",
	"parseFloat",
	"parseInt"
];

// (a function a built-in holds, as a key: not called, so not bound)
function method(holder: unknown, name: string): unknown {
	return (holder as Record<string, unknown> | undefined)?.[name];
}

// (a built-in's own functions: its methods, or a prototype's)
function functionsOf(holder: unknown): unknown[] {
	if (holder === null || (typeof holder !== "object" && typeof holder !== "function")) {
		return [];
	}

	return Object.getOwnPropertyNames(holder).flatMap(function(name) {
		const descriptor = Object.getOwnPropertyDescriptor(holder, name);

		return typeof descriptor?.value === "function"
			? [descriptor.value]
			: [];
	});
}

const BUILT_INS = new Set<unknown>();

for (const name of BUILT_IN_GLOBALS) {
	const value = (globalThis as Record<string, unknown>)[name] as { "prototype"?: unknown } | undefined;

	if (typeof value === "function") {
		BUILT_INS.add(value);
		functionsOf(value.prototype).forEach((each) => BUILT_INS.add(each));
	}

	functionsOf(value).forEach((each) => BUILT_INS.add(each));
}

// (the prototypes no global names: typed arrays', iterators')
const TYPED_ARRAY = Object.getPrototypeOf(Int8Array) as { "prototype": Record<string, unknown> };

for (const holder of [
	TYPED_ARRAY,
	TYPED_ARRAY.prototype,
	Object.getPrototypeOf([][Symbol.iterator]()),
	Object.getPrototypeOf(new Map().entries()),
	Object.getPrototypeOf(new Set().values()),
	Object.getPrototypeOf(""[Symbol.iterator]()),
	Object.getPrototypeOf(/a/u[Symbol.matchAll](""))
]) {
	functionsOf(holder).forEach((each) => BUILT_INS.add(each));
}

// The functions tsval makes and hands the program, as a promise's resolving functions: built-ins too.
export const OWN = new WeakSet<object>();

// What reads the clock or random numbers, by its name: `Date` only with no arguments.
const CLOCK = new Map<unknown, { "name": string; "bare"?: true }>([
	[
		Date,
		{ "name": "Date", "bare": true }
	],
	[
		method(Date, "now"),
		{ "name": "Date.now" }
	],
	[
		method(Math, "random"),
		{ "name": "Math.random" }
	],
	[
		method(globalThis.performance, "now"),
		{ "name": "performance.now" }
	],
	[
		method(globalThis.crypto, "randomUUID"),
		{ "name": "crypto.randomUUID" }
	],
	[
		method(globalThis.crypto, "getRandomValues"),
		{ "name": "crypto.getRandomValues" }
	]
]);

CLOCK.delete(undefined);

// What writes into what it's given: its receiver, or its first argument (`first`).
const WRITERS = new Map<unknown, { "name": string; "first"?: true }>();

for (const name of [
	"push",
	"pop",
	"shift",
	"unshift",
	"splice",
	"sort",
	"reverse",
	"fill",
	"copyWithin"
]) {
	WRITERS.set(method(Array.prototype, name), { "name": name });
}

for (const [kind, names] of [
	[
		Map,
		["set", "delete", "clear"]
	],
	[
		Set,
		["add", "delete", "clear"]
	],
	[
		WeakMap,
		["set", "delete"]
	],
	[
		WeakSet,
		["add", "delete"]
	]
] as const) {
	for (const name of names) {
		WRITERS.set(method(kind.prototype, name), { "name": name });
	}
}

for (const name of [
	"assign",
	"defineProperty",
	"defineProperties",
	"setPrototypeOf",
	"freeze",
	"seal",
	"preventExtensions"
]) {
	WRITERS.set(method(Object, name), { "name": name, "first": true });
}

for (const name of [
	"set",
	"defineProperty",
	"deleteProperty",
	"setPrototypeOf",
	"preventExtensions"
]) {
	WRITERS.set(method(Reflect, name), { "name": "Reflect." + name, "first": true });
}

for (const name of [
	"set",
	"fill",
	"sort",
	"reverse",
	"copyWithin"
]) {
	WRITERS.set(TYPED_ARRAY.prototype[name], { "name": name });
}

for (const name of Object.getOwnPropertyNames(Date.prototype).filter((each) => each.startsWith("set"))) {
	WRITERS.set(method(Date.prototype, name), { "name": name });
}

// What returns something it made.
const FRESH = new Set<unknown>([
	...[
		"map",
		"filter",
		"slice",
		"concat",
		"flat",
		"flatMap",
		"toSorted",
		"toReversed",
		"toSpliced",
		"with"
	].map((name) => method(Array.prototype, name)),
	Array.from,
	Array.of,
	...[
		"keys",
		"values",
		"entries",
		"fromEntries",
		"groupBy"
	].map((name) => method(Object, name)),
	method(JSON, "parse"),
	method(String.prototype, "split"),
	method(String.prototype, "match")
]);

// A host call, as it starts: what it reads, writes or does, told to each call on the stack it makes impure.
export function calling(machine: Machine, fn: unknown, receiver: unknown, values: unknown[], constructing: boolean): void {
	const clock = CLOCK.get(fn);
	const effect = machine.effects.get(fn);
	const writer = constructing
		? undefined
		: WRITERS.get(fn);

	machine.origins?.native(fn, receiver, values, writer === undefined
		? undefined
		: {
				"object": writer.first === true
					? values[0]
					: receiver,
				"value": values.at(-1)
			});

	if (clock !== undefined) {
		if (clock.bare !== true || values.length === 0) {
			machine.wrote(0, clock.name, "nondeterministic");
		}
	} else if (effect !== undefined) {
		machine.wrote(0, effect, "effect");
	} else if (writer !== undefined) {
		machine.wrote(machine.bornOf(writer.first === true
			? values[0]
			: receiver), writer.name);
	} else if (!BUILT_INS.has(fn) && !OWN.has(fn as object)) {
		machine.wrote(0, (fn as { "name"?: string }).name || "(a host function)", "unwatched");
	}
}

// What a host call gave back: made by it, when it's what `new` made or what a built-in makes.
export function called(machine: Machine, fn: unknown, value: unknown, constructing: boolean): unknown {
	machine.origins?.gave(value);

	return constructing || FRESH.has(fn)
		? machine.made(value)
		: value;
}
