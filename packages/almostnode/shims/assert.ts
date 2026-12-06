/**
 * Node.js assert module shim
 * Provides assertion testing utilities
 */

type ErrorValidator = (abstract new (...args: never[]) => unknown) | ((...args: never[]) => unknown);

/**
 * AssertionError class - thrown when an assertion fails
 */
export class AssertionError extends Error {
	public actual: unknown;
	public expected: unknown;
	public operator: string;
	public generatedMessage: boolean;
	public code = "ERR_ASSERTION";

	public constructor(options: {
		"message"?: string;
		"actual"?: unknown;
		"expected"?: unknown;
		"operator"?: string;
		"stackStartFn"?: (...args: never[]) => unknown;
	}) {
		const message = options.message
			|| `${JSON.stringify(options.actual)} ${options.operator || "=="} ${JSON.stringify(options.expected)}`;

		super(message);
		this.name = "AssertionError";
		this.actual = options.actual;
		this.expected = options.expected;
		this.operator = options.operator || "";
		this.generatedMessage = !options.message;

    // Capture stack trace, excluding the constructor
		if (Error.captureStackTrace && options.stackStartFn) {
			Error.captureStackTrace(this, options.stackStartFn);
		}
	}
}

/**
 * Deep equality check
 */
// Equal as Node's legacy assert.equal has it: by ==, and NaN equal to NaN.
function looselyEqual(actual: unknown, expected: unknown): boolean {
	// eslint-disable-next-line eqeqeq -- Node's legacy equal and deepEqual compare primitives with ==.
	return actual == expected || (Number.isNaN(actual) && Number.isNaN(expected));
}

const isPrimitive = (value: unknown): boolean => typeof value !== "object" || value === null;

function isDeepStrictEqual(actual: unknown, expected: unknown, loose = false): boolean {
  // Same reference or primitive equality
	if (actual === expected) {
		return true;
	}

	// (loosely, two primitives are equal as == has them: 1 and "1", null and undefined)
	if (loose && isPrimitive(actual) && isPrimitive(expected)) {
		return looselyEqual(actual, expected);
	}

  // Handle null/undefined
	if (actual === null || expected === null || actual === undefined || expected === undefined) {
		return actual === expected;
	}

  // Type check
	if (typeof actual !== typeof expected) {
		return false;
	}

  // NaN check
	if (typeof actual === "number" && Number.isNaN(actual) && Number.isNaN(expected)) {
		return true;
	}

	return structuresEqual(actual, expected, loose);
}

function structuresEqual(actual: unknown, expected: unknown, loose: boolean): boolean {
  // Date comparison
	if (actual instanceof Date && expected instanceof Date) {
		return actual.getTime() === expected.getTime();
	}

  // RegExp comparison
	if (actual instanceof RegExp && expected instanceof RegExp) {
		return actual.source === expected.source && actual.flags === expected.flags;
	}

  // Array comparison
	if (Array.isArray(actual) && Array.isArray(expected)) {
		return arraysEqual(actual, expected, loose);
	}

  // Buffer/Uint8Array comparison
	if (actual instanceof Uint8Array && expected instanceof Uint8Array) {
		return bytesEqual(actual, expected);
	}

  // Map comparison
	if (actual instanceof Map && expected instanceof Map) {
		return mapsEqual(actual, expected, loose);
	}

  // Set comparison
	if (actual instanceof Set && expected instanceof Set) {
		return setsEqual(actual, expected, loose);
	}

  // Object comparison
	if (typeof actual === "object" && typeof expected === "object") {
		return objectsEqual(actual, expected, loose);
	}

	return false;
}

function arraysEqual(actual: unknown[], expected: unknown[], loose: boolean): boolean {
	if (actual.length !== expected.length) {
		return false;
	}

	for (let index = 0; index < actual.length; index++) {
		if (!isDeepStrictEqual(actual[index], expected[index], loose)) {
			return false;
		}
	}

	return true;
}

function bytesEqual(actual: Uint8Array, expected: Uint8Array): boolean {
	if (actual.length !== expected.length) {
		return false;
	}

	for (let index = 0; index < actual.length; index++) {
		if (actual[index] !== expected[index]) {
			return false;
		}
	}

	return true;
}

function mapsEqual(actual: Map<unknown, unknown>, expected: Map<unknown, unknown>, loose: boolean): boolean {
	if (actual.size !== expected.size) {
		return false;
	}

	const actualEntries = Array.from(actual.entries());

	for (const [key, value] of actualEntries) {
		if (!expected.has(key) || !isDeepStrictEqual(value, expected.get(key), loose)) {
			return false;
		}
	}

	return true;
}

function setsEqual(actual: Set<unknown>, expected: Set<unknown>, loose: boolean): boolean {
	if (actual.size !== expected.size) {
		return false;
	}

	const actualValues = Array.from(actual.values());
	const expectedValues = Array.from(expected.values());

	for (const value of actualValues) {
    // For objects, need deep comparison
		if (!expected.has(value) && !expectedValues.some((expectedValue) => isDeepStrictEqual(value, expectedValue, loose))) {
			return false;
		}
	}

	return true;
}

function objectsEqual(actual: object, expected: object, loose: boolean): boolean {
	const actualKeys = Object.keys(actual);
	const expectedKeys = Object.keys(expected);

	if (actualKeys.length !== expectedKeys.length) {
		return false;
	}

	for (const key of actualKeys) {
		if (!Object.hasOwn(expected, key)) {
			return false;
		}

		if (!isDeepStrictEqual(
			(actual as Record<string, unknown>)[key],
			(expected as Record<string, unknown>)[key],
			loose
		)) {
			return false;
		}
	}

	return true;
}

type ErrorExpectation = RegExp | ErrorValidator | Error | { "message"?: RegExp | string; "code"?: string };

// What throws() and rejects() check of the value thrown, given a validator
function validateError(
	reason: unknown,
	validator: ErrorExpectation,
	message: string | undefined,
	operator: "throws" | "rejects",
	stackStartFn: (...args: never[]) => unknown
): void {
	const noun = operator === "throws"
		? "error"
		: "rejection";

	if (validator instanceof RegExp) {
		const errMessage = reason instanceof Error
			? reason.message
			// eslint-disable-next-line ts/no-base-to-string -- What was thrown can be anything, and its string is what's matched.
			: String(reason);

		if (!validator.test(errMessage)) {
			throw new AssertionError({
				"message": message || `The ${noun} message did not match the regular expression`,
				"actual": reason,
				"expected": validator,
				"operator": operator,
				"stackStartFn": stackStartFn
			});
		}
	} else if (typeof validator === "function") {
		if (!(reason instanceof (validator as new (...args: unknown[]) => Error))) {
			throw new AssertionError({
				"message": message || `The ${noun} is not an instance of the expected type`,
				"actual": reason,
				"expected": validator,
				"operator": operator,
				"stackStartFn": stackStartFn
			});
		}
	} else if (typeof validator === "object") {
		const expected = validator as { "message"?: RegExp | string; "code"?: string };
		const err = reason as Error & { "code"?: string };

		if (expected.message !== undefined) {
			// eslint-disable-next-line ts/no-base-to-string -- What was thrown can be anything, and its string is what's matched.
			const errMsg = err.message || String(reason);

			if (expected.message instanceof RegExp
				? !expected.message.test(errMsg)
				: errMsg !== expected.message) {
				throw new AssertionError({
					"message": message || `The ${noun} message did not match`,
					"actual": errMsg,
					"expected": expected.message,
					"operator": operator,
					"stackStartFn": stackStartFn
				});
			}
		}

		if (expected.code !== undefined && err.code !== expected.code) {
			throw new AssertionError({
				"message": message || `The ${noun} code did not match`,
				"actual": err.code,
				"expected": expected.code,
				"operator": operator,
				"stackStartFn": stackStartFn
			});
		}
	}
}

/**
 * Main assert function - tests if value is truthy
 */
function assert(value: unknown, message?: string | Error): asserts value {
	if (!value) {
		if (message instanceof Error) {
			throw message;
		}

		throw new AssertionError({
			"message": message || "The expression evaluated to a falsy value",
			"actual": value,
			"expected": true,
			"operator": "==",
			"stackStartFn": assert
		});
	}
}

/**
 * Alias for assert()
 */
assert.ok = function ok(value: unknown, message?: string | Error): asserts value {
	if (!value) {
		if (message instanceof Error) {
			throw message;
		}

		throw new AssertionError({
			"message": message || "The expression evaluated to a falsy value",
			"actual": value,
			"expected": true,
			"operator": "==",
			"stackStartFn": ok
		});
	}
};

/**
 * Tests strict equality (===)
 */
assert.strictEqual = function strictEqual(
	actual: unknown,
	expected: unknown,
	message?: string | Error
): void {
	if (actual !== expected) {
		if (message instanceof Error) {
			throw message;
		}

		throw new AssertionError({
			"message": message,
			"actual": actual,
			"expected": expected,
			"operator": "===",
			"stackStartFn": strictEqual
		});
	}
};

/**
 * Tests strict inequality (!==)
 */
assert.notStrictEqual = function notStrictEqual(
	actual: unknown,
	expected: unknown,
	message?: string | Error
): void {
	if (actual === expected) {
		if (message instanceof Error) {
			throw message;
		}

		throw new AssertionError({
			"message": message,
			"actual": actual,
			"expected": expected,
			"operator": "!==",
			"stackStartFn": notStrictEqual
		});
	}
};

/**
 * Tests deep strict equality
 */
assert.deepStrictEqual = function deepStrictEqual<T>(
	actual: T,
	expected: T,
	message?: string | Error
): void {
	if (!isDeepStrictEqual(actual, expected)) {
		if (message instanceof Error) {
			throw message;
		}

		throw new AssertionError({
			"message": message,
			"actual": actual,
			"expected": expected,
			"operator": "deepStrictEqual",
			"stackStartFn": deepStrictEqual
		});
	}
};

/**
 * Tests deep strict inequality
 */
assert.notDeepStrictEqual = function notDeepStrictEqual<T>(
	actual: T,
	expected: T,
	message?: string | Error
): void {
	if (isDeepStrictEqual(actual, expected)) {
		if (message instanceof Error) {
			throw message;
		}

		throw new AssertionError({
			"message": message,
			"actual": actual,
			"expected": expected,
			"operator": "notDeepStrictEqual",
			"stackStartFn": notDeepStrictEqual
		});
	}
};

/**
 * Expects function to throw an error
 */
assert.throws = function throws(
	fn: () => unknown,
	errorOrMessage?: ErrorExpectation | string,
	message?: string
): void {
	let threw = false;
	let thrownError: unknown;

	try {
		fn();
	} catch (err) {
		threw = true;
		thrownError = err;
	}

	if (!threw) {
		throw new AssertionError({
			"message": typeof errorOrMessage === "string"
				? errorOrMessage
				: (message || "Expected function to throw"),
			"actual": undefined,
			"expected": errorOrMessage,
			"operator": "throws",
			"stackStartFn": throws
		});
	}

	// Validate the thrown error if a validator was provided
	if (errorOrMessage !== undefined && typeof errorOrMessage !== "string") {
		validateError(thrownError, errorOrMessage, message, "throws", throws);
	}
};

/**
 * Expects function to not throw an error
 */
assert.doesNotThrow = function doesNotThrow(
	fn: () => unknown,
	errorOrMessage?: RegExp | ErrorValidator | string,
	message?: string
): void {
	try {
		fn();
	} catch (err) {
    // If no validator provided, any throw is a failure
		if (errorOrMessage === undefined || typeof errorOrMessage === "string") {
			throw new AssertionError({
				"message": typeof errorOrMessage === "string"
					? errorOrMessage
					: (message || "Expected function not to throw"),
				"actual": err,
				"expected": undefined,
				"operator": "doesNotThrow",
				"stackStartFn": doesNotThrow
			});
		}

    // If validator provided, only matching errors are failures
		if (errorOrMessage instanceof RegExp) {
			const errMessage = err instanceof Error
				? err.message
				: String(err);

			if (errorOrMessage.test(errMessage)) {
				throw new AssertionError({
					"message": message || "Expected function not to throw matching error",
					"actual": err,
					"expected": errorOrMessage,
					"operator": "doesNotThrow",
					"stackStartFn": doesNotThrow
				});
			}
		} else if (typeof errorOrMessage === "function") {
			if (err instanceof (errorOrMessage as new (...args: unknown[]) => Error)) {
				throw new AssertionError({
					"message": message || "Expected function not to throw error of this type",
					"actual": err,
					"expected": errorOrMessage,
					"operator": "doesNotThrow",
					"stackStartFn": doesNotThrow
				});
			}
		}
	}
};

/**
 * Expects promise to reject
 */
assert.rejects = async function rejects(
	asyncFn: Promise<unknown> | (() => Promise<unknown>),
	errorOrMessage?: ErrorExpectation | string,
	message?: string
): Promise<void> {
	const promise = typeof asyncFn === "function"
		? asyncFn()
		: asyncFn;

	let rejected = false;
	let rejectionReason: unknown;

	try {
		await promise;
	} catch (err) {
		rejected = true;
		rejectionReason = err;
	}

	if (!rejected) {
		throw new AssertionError({
			"message": typeof errorOrMessage === "string"
				? errorOrMessage
				: (message || "Expected promise to reject"),
			"actual": undefined,
			"expected": errorOrMessage,
			"operator": "rejects",
			"stackStartFn": rejects
		});
	}

	// Validate the rejection reason if a validator was provided
	if (errorOrMessage !== undefined && typeof errorOrMessage !== "string") {
		validateError(rejectionReason, errorOrMessage, message, "rejects", rejects);
	}
};

/**
 * Expects promise to not reject
 */
assert.doesNotReject = async function doesNotReject(
	asyncFn: Promise<unknown> | (() => Promise<unknown>),
	errorOrMessage?: RegExp | ErrorValidator | string,
	message?: string
): Promise<void> {
	const promise = typeof asyncFn === "function"
		? asyncFn()
		: asyncFn;

	try {
		await promise;
	} catch (err) {
    // If no validator provided, any rejection is a failure
		if (errorOrMessage === undefined || typeof errorOrMessage === "string") {
			throw new AssertionError({
				"message": typeof errorOrMessage === "string"
					? errorOrMessage
					: (message || "Expected promise not to reject"),
				"actual": err,
				"expected": undefined,
				"operator": "doesNotReject",
				"stackStartFn": doesNotReject
			});
		}

    // If validator provided, only matching rejections are failures
		if (errorOrMessage instanceof RegExp) {
			const errMessage = err instanceof Error
				? err.message
				: String(err);

			if (errorOrMessage.test(errMessage)) {
				throw new AssertionError({
					"message": message || "Expected promise not to reject with matching error",
					"actual": err,
					"expected": errorOrMessage,
					"operator": "doesNotReject",
					"stackStartFn": doesNotReject
				});
			}
		} else if (typeof errorOrMessage === "function") {
			if (err instanceof (errorOrMessage as new (...args: unknown[]) => Error)) {
				throw new AssertionError({
					"message": message || "Expected promise not to reject with error of this type",
					"actual": err,
					"expected": errorOrMessage,
					"operator": "doesNotReject",
					"stackStartFn": doesNotReject
				});
			}
		}
	}
};

/**
 * Throws an AssertionError
 */
assert.fail = function fail(
	messageOrActual?: unknown,
	expected?: unknown,
	message?: string,
	operator?: string
): never {
	if (arguments.length === 0 || arguments.length === 1) {
		throw new AssertionError({
			"message": typeof messageOrActual === "string"
				? messageOrActual
				: "Failed",
			"stackStartFn": fail
		});
	}

	throw new AssertionError({
		"message": message,
		"actual": messageOrActual,
		"expected": expected,
		"operator": operator || "fail",
		"stackStartFn": fail
	});
};

/**
 * Tests if string matches regular expression
 */
assert.match = function match(
	string: string,
	regexp: RegExp,
	message?: string | Error
): void {
	if (!regexp.test(string)) {
		if (message instanceof Error) {
			throw message;
		}

		throw new AssertionError({
			"message": message || `The input did not match the regular expression`,
			"actual": string,
			"expected": regexp,
			"operator": "match",
			"stackStartFn": match
		});
	}
};

/**
 * Tests if string does not match regular expression
 */
assert.doesNotMatch = function doesNotMatch(
	string: string,
	regexp: RegExp,
	message?: string | Error
): void {
	if (regexp.test(string)) {
		if (message instanceof Error) {
			throw message;
		}

		throw new AssertionError({
			"message": message || `The input was expected not to match the regular expression`,
			"actual": string,
			"expected": regexp,
			"operator": "doesNotMatch",
			"stackStartFn": doesNotMatch
		});
	}
};

/**
 * Throws if value is truthy (used for error-first callback patterns)
 */
assert.ifError = function ifError(value: unknown): void {
	if (value !== null && value !== undefined) {
		if (value instanceof Error) {
			throw value;
		}

		throw new AssertionError({
			// eslint-disable-next-line ts/restrict-template-expressions, ts/no-base-to-string -- Any value is an error here, as in Node.
			"message": `ifError got unwanted exception: ${value}`,
			"actual": value,
			"expected": null,
			"operator": "ifError",
			"stackStartFn": ifError
		});
	}
};

// Node's legacy assertions, which compare loosely where strict mode's don't: what each throws when its comparison fails.
function looseAssertion(operator: "==" | "!=" | "deepEqual" | "notDeepEqual", holds: (actual: unknown, expected: unknown) => boolean) {
	return function loosely(actual: unknown, expected: unknown, message?: string | Error): void {
		if (!holds(actual, expected)) {
			if (message instanceof Error) {
				throw message;
			}

			throw new AssertionError({
				"message": message,
				"actual": actual,
				"expected": expected,
				"operator": operator,
				"stackStartFn": loosely
			});
		}
	};
}

assert.equal = looseAssertion("==", looselyEqual);
assert.notEqual = looseAssertion("!=", (actual, expected) => !looselyEqual(actual, expected));
assert.deepEqual = looseAssertion("deepEqual", (actual, expected) => isDeepStrictEqual(actual, expected, true));
assert.notDeepEqual = looseAssertion("notDeepEqual", (actual, expected) => !isDeepStrictEqual(actual, expected, true));

// Export the AssertionError class on the assert function
assert.AssertionError = AssertionError;

// Strict mode, as a module's inline tests use it: its equal and deepEqual are strictEqual and deepStrictEqual, as Node's are.
const strict = Object.assign(function strict(value: unknown, message?: string | Error): asserts value {
	assert(value, message);
}, assert, {
	"equal": assert.strictEqual,
	"notEqual": assert.notStrictEqual,
	"deepEqual": assert.deepStrictEqual,
	"notDeepEqual": assert.notDeepStrictEqual
});

strict.strict = strict;
assert.strict = strict;

export default assert;
export { assert };
