/**
 * Node.js util module shim
 * Basic utility functions
 */
import assertShim from "node:assert";
import { parseArgs } from "node:util";
// Node's own inspect and format, from its util.js: values print as Node 24 prints them, but for what only V8 can see
// from inside, a promise's value, an iterator's entries and a WeakMap's.
import { format, formatWithOptions, inspect, stripVTControlCharacters } from "node-inspect-extracted";
import { isEntry } from "@brianjenkins94/util/env";

type Constructor = (abstract new (...args: never[]) => unknown) | ((...args: never[]) => unknown);

export function inherits(
	ctor: Constructor,
	superCtor: Constructor
): void {
	if (ctor === undefined || ctor === null) {
		throw new TypeError("inherits: ctor must be a function");
	}

	if (superCtor === undefined || superCtor === null) {
    // Some packages call inherits with undefined as a no-op, just return
		return;
	}

	if (superCtor.prototype === undefined) {
    // Skip if superCtor doesn't have a prototype
		return;
	}

	(ctor as unknown as Record<string, unknown>)["super_"] = superCtor;
	Object.setPrototypeOf(ctor.prototype, superCtor.prototype);
}

export function deprecate<T extends (...args: never[]) => unknown>(
	fn: T,
	msg: string,
	code?: string
): T {
	let warned = false;

	function deprecated(this: unknown, ...args: unknown[]) {
		if (!warned) {
			console.warn(`DeprecationWarning: ${msg}${code
				? ` (${code})`
				: ""}`);
			warned = true;
		}

		return fn.apply(this, args as never[]);
	}

	return deprecated as unknown as T;
}

export function promisify<T>(fn: (...args: never[]) => void): (...args: unknown[]) => Promise<T> {
	return (...args: unknown[]) => {
		return new Promise((resolve, reject) => {
			(fn as (...args: unknown[]) => void)(...args, (err: Error | null, result: T) => {
				if (err) {
					reject(err);
				} else {
					resolve(result);
				}
			});
		});
	};
}

export function callbackify<T>(fn: (...args: never[]) => Promise<T>): (...args: unknown[]) => void {
	return (...args: unknown[]) => {
		const callback = args.pop() as (err: Error | null, result: T) => void;

		(fn as (...args: unknown[]) => Promise<T>)(...args)
			.then((result) => { callback(null, result); })
			.catch((err: unknown) => { callback(err as Error, undefined); });
	};
}

export function isArray(value: unknown): value is unknown[] {
	return Array.isArray(value);
}

export function isBoolean(value: unknown): value is boolean {
	return typeof value === "boolean";
}

export function isNull(value: unknown): value is null {
	return value === null;
}

export function isNullOrUndefined(value: unknown): value is null | undefined {
	return value === null || value === undefined;
}

export function isNumber(value: unknown): value is number {
	return typeof value === "number";
}

export function isString(value: unknown): value is string {
	return typeof value === "string";
}

export function isUndefined(value: unknown): value is undefined {
	return value === undefined;
}

export function isRegExp(value: unknown): value is RegExp {
	return value instanceof RegExp;
}

export function isObject(value: unknown): value is object {
	return typeof value === "object" && value !== null;
}

export function isDate(value: unknown): value is Date {
	return value instanceof Date;
}

export function isError(value: unknown): value is Error {
	return value instanceof Error;
}

export function isFunction(value: unknown): value is (...args: unknown[]) => unknown {
	return typeof value === "function";
}

export function isPrimitive(value: unknown): boolean {
	return value === null || (typeof value !== "object" && typeof value !== "function");
}

export function isBuffer(value: unknown): boolean {
	return value instanceof Uint8Array;
}

/**
 * Returns a function that logs debug messages when NODE_DEBUG includes the section
 */
export function debuglog(section: string): (...args: unknown[]) => void {
	const nodeDebug = (typeof process !== "undefined" && process.env?.["NODE_DEBUG"]) || "";
	const enabled = nodeDebug.toLowerCase().includes(section.toLowerCase());

	if (enabled) {
		return (...args: unknown[]) => {
			console.error(`${section.toUpperCase()} ${process?.pid || 0}:`, ...args);
		};
	}

  // Return a no-op function
	return () => {
		// (NODE_DEBUG doesn't name this section, so there's nothing to log)
	};
}

// Alias for debuglog
export const debug = debuglog;

// The ANSI codes that open and close each of Node's styles (util.inspect.colors).
const STYLES: Record<string, [number, number]> = {
	"reset": [0, 0],
	"bold": [1, 22],
	"dim": [2, 22],
	"italic": [3, 23],
	"underline": [4, 24],
	"blink": [5, 25],
	"inverse": [7, 27],
	"hidden": [8, 28],
	"strikethrough": [9, 29],
	"doubleunderline": [21, 24],
	"framed": [51, 54],
	"overlined": [53, 55],
	"gray": [90, 39],
	"grey": [90, 39],
	"bgGray": [100, 49],
	"bgGrey": [100, 49]
};

// (each color, its bright one, and each as a background)
for (const [index, color] of [
	"black",
	"red",
	"green",
	"yellow",
	"blue",
	"magenta",
	"cyan",
	"white"
].entries()) {
	const background = `bg${color[0].toUpperCase()}${color.slice(1)}`;

	STYLES[color] = [30 + index, 39];
	STYLES[`${color}Bright`] = [90 + index, 39];
	STYLES[background] = [40 + index, 49];
	STYLES[`${background}Bright`] = [100 + index, 49];
}

// Text in a style, or several, as Node's styleText writes it: plain where it's checked for a stream that can't show
// color, as a run's stdout, which isn't a terminal, can't. rolldown styles its warnings so.
export function styleText(format: string | string[], text: string, { validateStream = true, stream = globalThis.process?.stdout }: { "validateStream"?: boolean; "stream"?: { "isTTY"?: boolean } } = {}): string {
	let left = "";
	let right = "";

	for (const style of [format].flat()) {
		if (STYLES[style] === undefined && style !== "none") {
			throw new TypeError(`The argument 'format' must be one of: ${Object.keys(STYLES).join(", ")}. Received ${JSON.stringify(style)}`);
		}

		if (style !== "none") {
			left += `\u001B[${STYLES[style][0]}m`;
			right = `\u001B[${STYLES[style][1]}m${right}`;
		}
	}

	return validateStream && stream?.isTTY !== true
		? text
		: `${left}${text}${right}`;
}

// Whether two values are equal as assert.deepStrictEqual has them, by its own comparison: typescript-estree compares
// its project service's options so.
export function isDeepStrictEqual(actual: unknown, expected: unknown): boolean {
	try {
		assertShim.deepStrictEqual(actual, expected);

		return true;
	} catch {
		return false;
	}
}

export const types = {
	"isArray": isArray,
	"isBoolean": isBoolean,
	"isNull": isNull,
	"isNullOrUndefined": isNullOrUndefined,
	"isNumber": isNumber,
	"isString": isString,
	"isUndefined": isUndefined,
	"isRegExp": isRegExp,
	"isObject": isObject,
	"isDate": isDate,
	"isError": isError,
	"isFunction": isFunction,
	"isPrimitive": isPrimitive,
	"isBuffer": isBuffer
};

// Re-export TextEncoder and TextDecoder from global
export const { TextEncoder } = globalThis;
export const { TextDecoder } = globalThis;

// Node's own: in the editor, node:util is @pkgjs/parseargs, the same parser published on its own.
export { format, formatWithOptions, inspect, parseArgs, stripVTControlCharacters };

export default {
	"format": format,
	"formatWithOptions": formatWithOptions,
	"inspect": inspect,
	"inherits": inherits,
	"deprecate": deprecate,
	"promisify": promisify,
	"callbackify": callbackify,
	"debuglog": debuglog,
	"debug": debug,
	"stripVTControlCharacters": stripVTControlCharacters,
	"styleText": styleText,
	"isDeepStrictEqual": isDeepStrictEqual,
	"isArray": isArray,
	"isBoolean": isBoolean,
	"isNull": isNull,
	"isNullOrUndefined": isNullOrUndefined,
	"isNumber": isNumber,
	"isString": isString,
	"isUndefined": isUndefined,
	"isRegExp": isRegExp,
	"isObject": isObject,
	"isDate": isDate,
	"isError": isError,
	"isFunction": isFunction,
	"isPrimitive": isPrimitive,
	"isBuffer": isBuffer,
	"types": types,
	"TextEncoder": TextEncoder,
	"TextDecoder": TextDecoder,
	"parseArgs": parseArgs
};

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const node = await import("node:util");

	// An object with no format, and what follows a format's placeholders, are printed as Node's format prints them, as
	// workerd's logs print a Worker's console.log of a record.
	const record = { "path": "/health", "level": 30 };
	const nested = { "x": 1 };

	assert.equal(format(record), node.format(record));
	assert.equal(format("a %s", "b", nested), node.format("a %s", "b", nested));
	assert.equal(format("plain", 2, "three"), node.format("plain", 2, "three"));

	// Values are inspected as Node inspects them, past two levels, by class and across lines, as a program logs them.
	class Point {
		public x = 1;
		public y = { "z": { "deep": { "deeper": [1, 2] } } };
	}

	const circular: Record<string, unknown> = { "name": "loop", "items": new Map([["a", new Set([1])]]) };

	circular["self"] = circular;

	for (const value of [new Point(), circular, Array.from({ "length": 30 }, (_, index) => `line ${index}`), new Error("Bad input.")]) {
		assert.equal(inspect(value), node.inspect(value));
		assert.equal(inspect(value, { "depth": 0, "colors": true }), node.inspect(value, { "depth": 0, "colors": true }));
	}

	// Styled text is Node's, each style's codes in turn, as rolldown styles its warnings.
	for (const style of [
		"red",
		["bold", "yellowBright"],
		["bgBlue", "underline", "gray"]
	]) {
		assert.equal(styleText(style, "warning", { "validateStream": false }), node.styleText(style as Parameters<typeof node.styleText>[0], "warning", { "validateStream": false }));
	}

	// Deep equality is assert.deepStrictEqual's, as Node's is.
	const same = {
		"project": ["a"]
	};
	const numbered = {
		"project": [1]
	};
	const named = {
		"project": ["1"]
	};

	assert.equal(isDeepStrictEqual(same, structuredClone(same)), true);
	assert.equal(isDeepStrictEqual(numbered, named), node.isDeepStrictEqual(numbered, named));
}
