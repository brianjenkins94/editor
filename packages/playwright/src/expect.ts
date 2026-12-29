/**
 * Playwright's `expect`: of a locator, assertions that ask again until they hold or their timeout passes (toBeVisible,
 * toHaveText…); of any other value, the plain ones a test file uses beside them (toBe, toEqual…). Each has `.not`.
 */
import { isEntry } from "@brianjenkins94/util/env";

import { Locator, TimeoutError } from "./locator";

type Text = string | RegExp;

/** How long a locator's assertion keeps asking (Playwright's expect timeout). */
const EXPECT_TIMEOUT = 5000;

const normalized = (text: string): string => text.replaceAll(/\s+/gu, " ").trim();

/** Deep equality for toEqual: the same primitives, arrays of equal items, objects with equal own enumerable entries,
 *  dates and RegExps by value. (Not node:util's, so the package runs where Node's modules aren't.) */
function deepEqual(one: unknown, other: unknown, strict = false): boolean {
	if (Object.is(one, other)) {
		return true;
	}

	if (typeof one !== "object" || typeof other !== "object" || one === null || other === null || (strict && Object.getPrototypeOf(one) !== Object.getPrototypeOf(other))) {
		return false;
	}

	if (one instanceof Date || other instanceof Date) {
		return one instanceof Date && other instanceof Date && Object.is(one.getTime(), other.getTime());
	}

	if (one instanceof RegExp || other instanceof RegExp) {
		return one instanceof RegExp && other instanceof RegExp && String(one) === String(other);
	}

	if (one instanceof Map || other instanceof Map) {
		return one instanceof Map && other instanceof Map && one.size === other.size && [...one].every(([key, value]) => other.has(key) && deepEqual(value, other.get(key), strict));
	}

	if (one instanceof Set || other instanceof Set) {
		return one instanceof Set && other instanceof Set && one.size === other.size && [...one].every((value) => other.has(value) || [...other].some((each) => deepEqual(value, each, strict)));
	}

	if (Array.isArray(one) !== Array.isArray(other)) {
		return false;
	}

	const keysOf = (value: object): string[] => Object.keys(value).filter((key) => strict || (value as Record<string, unknown>)[key] !== undefined);
	const keys = keysOf(one);

	return keys.length === keysOf(other).length && keys.every((key) => Object.hasOwn(other, key) && deepEqual((one as Record<string, unknown>)[key], (other as Record<string, unknown>)[key], strict));
}

/** `text` as an assertion matches it: a RegExp tests it; a string is it (or with `contains`, is in it), whitespace collapsed. */
function textMatches(text: string, expected: Text, contains: boolean): boolean {
	if (typeof expected !== "string") {
		return expected.test(text);
	}

	return contains
		? normalized(text).includes(normalized(expected))
		: normalized(text) === normalized(expected);
}

/** An expected text as the failure says it: a string quoted, a RegExp as written. */
function shown(expected: Text): string {
	return typeof expected === "string"
		? JSON.stringify(expected)
		: String(expected);
}

class AssertionError extends Error {
	public override name = "AssertionError";
}

interface Options { "timeout"?: number }

/** A locator's assertions, waiting; `negated` for `.not`. */
class LocatorAssertions {
	private readonly locator: Locator;
	private readonly negated: boolean;

	public constructor(locator: Locator, negated = false) {
		this.locator = locator;
		this.negated = negated;
	}

	public get not(): LocatorAssertions {
		return new LocatorAssertions(this.locator, !this.negated);
	}

	/** Ask `read` until `holds(value)` is what's expected (not, for `.not`), or the timeout passes: then fail, saying what
	 *  was last read. */
	private async poll<T>(name: string, read: () => Promise<T>, holds: (value: T) => boolean, expected: string, options: Options = {}): Promise<void> {
		const deadline = Date.now() + (options.timeout ?? EXPECT_TIMEOUT);
		let last: T | undefined;
		let failure: unknown;

		for (;;) {
			try {
				last = await read();
				failure = undefined;

				if (holds(last) !== this.negated) {
					return;
				}
			} catch (error) {
				// (a strict-mode violation won't fix itself: say so at once)
				if (!(error instanceof TimeoutError) && String(error).includes("strict mode violation")) {
					throw error;
				}

				failure = error;
			}

			if (Date.now() >= deadline) {
				const received = failure === undefined
					? JSON.stringify(last)
					: String(failure);

				throw new AssertionError(`expect(${this.locator.description}).${this.negated ? "not." : ""}${name}(${expected}) failed — received ${received}`);
			}

			await new Promise((resolve) => {
				setTimeout(resolve, 100);
			});
		}
	}

	private readonly quick = { "timeout": 0 };

	public async toBeVisible(options?: Options): Promise<void> {
		await this.poll("toBeVisible", async () => this.locator.isVisible(), (value) => value, "", options);
	}

	public async toBeHidden(options?: Options): Promise<void> {
		await this.poll("toBeHidden", async () => this.locator.isHidden(), (value) => value, "", options);
	}

	public async toBeAttached(options?: Options): Promise<void> {
		await this.poll("toBeAttached", async () => this.locator.count(), (count) => count > 0, "", options);
	}

	public async toBeEnabled(options?: Options): Promise<void> {
		await this.poll("toBeEnabled", async () => this.locator.isEnabled(this.quick), (value) => value, "", options);
	}

	public async toBeDisabled(options?: Options): Promise<void> {
		await this.poll("toBeDisabled", async () => this.locator.isDisabled(this.quick), (value) => value, "", options);
	}

	public async toBeEditable(options?: Options): Promise<void> {
		await this.poll("toBeEditable", async () => this.locator.isEditable(this.quick), (value) => value, "", options);
	}

	public async toBeChecked(options: Options & { "checked"?: boolean } = {}): Promise<void> {
		const want = options.checked ?? true;

		await this.poll("toBeChecked", async () => this.locator.isChecked(this.quick), (value) => value === want, want ? "" : "{ checked: false }", options);
	}

	public async toBeFocused(options?: Options): Promise<void> {
		await this.poll("toBeFocused", async () => this.locator.isFocused(this.quick), (value) => value, "", options);
	}

	public async toHaveCount(count: number, options?: Options): Promise<void> {
		await this.poll("toHaveCount", async () => this.locator.count(), (value) => value === count, String(count), options);
	}

	/** Its text is `expected` (with an array, the texts of everything it finds, one for one). */
	public async toHaveText(expected: Text | Text[], options: Options & { "useInnerText"?: boolean } = {}): Promise<void> {
		await this.texts("toHaveText", expected, false, options);
	}

	public async toContainText(expected: Text | Text[], options: Options & { "useInnerText"?: boolean } = {}): Promise<void> {
		await this.texts("toContainText", expected, true, options);
	}

	private async texts(name: string, expected: Text | Text[], contains: boolean, options: Options & { "useInnerText"?: boolean }): Promise<void> {
		const read = async (): Promise<string[]> => (Array.isArray(expected)
			? (options.useInnerText === true
					? this.locator.allInnerTexts()
					: this.locator.allTexts())
			: [
					options.useInnerText === true
						? await this.locator.innerText(this.quick)
						: await this.locator.text(this.quick)
				]);
		const wanted = Array.isArray(expected)
			? expected
			: [expected];

		await this.poll(name, read, (texts) => texts.length === wanted.length && texts.every((text, index) => textMatches(text, wanted[index], contains)), Array.isArray(expected)
			? `[${wanted.map(shown).join(", ")}]`
			: shown(expected), options);
	}

	public async toHaveValue(expected: Text, options?: Options): Promise<void> {
		await this.poll("toHaveValue", async () => this.locator.inputValue(this.quick), (value) => (typeof expected === "string"
			? value === expected
			: expected.test(value)), shown(expected), options);
	}

	public async toHaveAttribute(name: string, expected?: Text, options?: Options): Promise<void> {
		await this.poll("toHaveAttribute", async () => this.locator.getAttribute(name, this.quick), (value) => (expected === undefined
			? value !== null
			: value !== null && (typeof expected === "string"
				? value === expected
				: expected.test(value))), expected === undefined
			? JSON.stringify(name)
			: `${JSON.stringify(name)}, ${shown(expected)}`, options);
	}

	public async toHaveCSS(name: string, expected: Text, options?: Options): Promise<void> {
		await this.poll("toHaveCSS", async () => this.locator.computedStyle(name, this.quick), (value) => (typeof expected === "string"
			? value === expected
			: expected.test(value)), `${JSON.stringify(name)}, ${shown(expected)}`, options);
	}

	public async toHaveClass(expected: Text, options?: Options): Promise<void> {
		await this.poll("toHaveClass", async () => this.locator.getAttribute("class", this.quick), (value) => (typeof expected === "string"
			? normalized(value ?? "") === normalized(expected)
			: expected.test(value ?? "")), shown(expected), options);
	}

	public async toHaveId(expected: Text, options?: Options): Promise<void> {
		await this.poll("toHaveId", async () => this.locator.getAttribute("id", this.quick), (value) => (typeof expected === "string"
			? value === expected
			: expected.test(value ?? "")), shown(expected), options);
	}
}

/** A plain value's assertions, at once. */
class ValueAssertions {
	private readonly actual: unknown;
	private readonly negated: boolean;

	public constructor(actual: unknown, negated = false) {
		this.actual = actual;
		this.negated = negated;
	}

	public get not(): ValueAssertions {
		return new ValueAssertions(this.actual, !this.negated);
	}

	private check(holds: boolean, name: string, expected: unknown = ""): void {
		if (holds === this.negated) {
			throw new AssertionError(`expect(${JSON.stringify(this.actual)}).${this.negated ? "not." : ""}${name}(${expected === ""
				? ""
				: JSON.stringify(expected)}) failed`);
		}
	}

	/** The function it's of, called until it doesn't throw (does, for `.not`): with no timeout, as long as its test has. */
	public async toPass({ timeout = 0, intervals = [100, 250, 500, 1000] }: Options & { "intervals"?: number[] } = {}): Promise<void> {
		const started = Date.now();

		for (let attempt = 0; ; attempt += 1) {
			let thrown: unknown;
			let passed = true;

			try {
				await (this.actual as () => unknown)();
			} catch (error) {
				thrown = error;
				passed = false;
			}

			if (passed !== this.negated) {
				return;
			}

			const wait = intervals[Math.min(attempt, intervals.length - 1)] ?? 1000;

			if (timeout > 0 && Date.now() + wait - started > timeout) {
				throw new AssertionError(`expect(…).${this.negated ? "not." : ""}toPass() failed after ${String(timeout)}ms${passed ? "" : ` — ${String(thrown)}`}`, { "cause": thrown });
			}

			await new Promise((resolve) => {
				setTimeout(resolve, wait);
			});
		}
	}

	public toBe(expected: unknown): void {
		this.check(Object.is(this.actual, expected), "toBe", expected);
	}

	public toEqual(expected: unknown): void {
		this.check(deepEqual(this.actual, expected), "toEqual", expected);
	}

	public toStrictEqual(expected: unknown): void {
		this.check(deepEqual(this.actual, expected, true), "toStrictEqual", expected);
	}

	public toBeTruthy(): void {
		this.check(Boolean(this.actual), "toBeTruthy");
	}

	public toBeFalsy(): void {
		this.check(!this.actual, "toBeFalsy");
	}

	public toBeDefined(): void {
		this.check(this.actual !== undefined, "toBeDefined");
	}

	public toBeUndefined(): void {
		this.check(this.actual === undefined, "toBeUndefined");
	}

	public toBeNull(): void {
		this.check(this.actual === null, "toBeNull");
	}

	public toContain(expected: unknown): void {
		this.check(typeof this.actual === "string"
			? this.actual.includes(String(expected))
			: Array.isArray(this.actual) && this.actual.includes(expected), "toContain", expected);
	}

	public toHaveLength(expected: number): void {
		this.check((this.actual as { "length"?: number } | null)?.length === expected, "toHaveLength", expected);
	}

	public toMatch(expected: Text): void {
		this.check(typeof this.actual === "string" && (typeof expected === "string"
			? this.actual.includes(expected)
			: expected.test(this.actual)), "toMatch", String(expected));
	}

	public toBeGreaterThan(expected: number): void {
		this.check((this.actual as number) > expected, "toBeGreaterThan", expected);
	}

	public toBeGreaterThanOrEqual(expected: number): void {
		this.check((this.actual as number) >= expected, "toBeGreaterThanOrEqual", expected);
	}

	public toBeLessThan(expected: number): void {
		this.check((this.actual as number) < expected, "toBeLessThan", expected);
	}

	public toBeLessThanOrEqual(expected: number): void {
		this.check((this.actual as number) <= expected, "toBeLessThanOrEqual", expected);
	}
}

export function expect(actual: Locator): LocatorAssertions;
export function expect(actual: unknown): ValueAssertions;
export function expect(actual: unknown): LocatorAssertions | ValueAssertions {
	return actual instanceof Locator
		? new LocatorAssertions(actual)
		: new ValueAssertions(actual);
}

type Matchers = Exclude<keyof ValueAssertions, "not" | "toPass">;
type Polled = Record<Matchers, (expected?: unknown) => Promise<void>>;

// A value read again until its matcher holds, or its time is up.
expect.poll = function(read: () => unknown, { timeout = EXPECT_TIMEOUT, intervals }: Options & { "intervals"?: number[] } = {}): Polled & { "not": Polled } {
	const polled = (negated: boolean): Polled => new Proxy({} as Polled, {
		"get": (_, name) => async (...expected: [unknown]) => new ValueAssertions(async () => {
			(new ValueAssertions(await read(), negated)[name as Matchers] as (expected: unknown) => void)(...expected);
		}).toPass({ "timeout": timeout, "intervals": intervals })
	});

	return Object.assign(Object.create(polled(false)) as Polled, { "not": polled(true) });
};

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	function fails(check: () => void, message?: RegExp) {
		assert.throws(check, (error: Error) => error.name === "AssertionError" && (message === undefined || message.test(error.message)));
	}

	class Point {
		public x = 1;
	}

	// each matcher on a value, and its .not
	expect(2).toBe(2);
	expect(Number.NaN).toBe(Number.NaN);
	fails(function() {
		expect({}).toBe({});
	});
	expect("x").toBeTruthy();
	expect(0).toBeFalsy();
	expect(0).toBeDefined();
	const absent: unknown[] = [undefined, null];

	expect(absent[0]).toBeUndefined();
	expect(absent[1]).toBeNull();
	expect("a needle here").toContain("needle");
	expect([1, 2, 3]).toContain(2);
	fails(() => {
		expect([
			{ "a": 1 }
		]).toContain({ "a": 1 });
	}, /toContain/u);
	expect([1, 2]).toHaveLength(2);
	expect("abc").toHaveLength(3);
	expect("total 20").toMatch(/\d+$/u);
	expect("total 20").toMatch("tal 2");
	expect(3).toBeGreaterThan(2);
	expect(3).toBeGreaterThanOrEqual(3);
	expect(2).toBeLessThan(3);
	expect(3).toBeLessThanOrEqual(3);
	expect(2).not.toBe(3);
	expect("").not.toBeTruthy();
	expect([1]).not.toContain(2);
	fails(function() {
		expect(3).not.toBeGreaterThan(2);
	}, /not\.toBeGreaterThan\(2\)/u);

	// toPass: a function called until it doesn't throw, or its time is up
	let calls = 0;
	const thirdTime = async () => {
		calls += 1;
		await Promise.resolve();
		expect(calls).toBe(3);
	};

	await expect(thirdTime).toPass({ "intervals": [1] });
	assert.equal(calls, 3);
	await expect(thirdTime).not.toPass({ "intervals": [1] });
	await assert.rejects(expect(thirdTime).toPass({ "timeout": 20, "intervals": [5] }), /toPass\(\) failed after 20ms[\s\S]*toBe\(3\) failed/u);

	// poll: a value read until its matcher holds
	let reads = 0;
	const next = async () => Promise.resolve(reads += 1);

	await expect.poll(next, { "intervals": [1] }).toBe(3);
	assert.equal(reads, 3);
	await expect.poll(next, { "intervals": [1] }).not.toBeLessThan(6);
	assert.equal(reads, 6);
	await assert.rejects(expect.poll(() => "no", { "timeout": 20, "intervals": [5] }).toBe("yes"), /failed after 20ms[\s\S]*"no"[\s\S]*toBe\("yes"\) failed/u);

	// toEqual: what it holds, at any depth, undefined properties and classes aside
	expect({
		"a": [
			1,
			{ "b": "c" }
		],
		"d": new Date(0)
	}).toEqual({
		"a": [
			1,
			{ "b": "c" }
		],
		"d": new Date(0)
	});
	fails(() => {
		expect({
			"a": [1, 2]
		}).toEqual({
			"a": [1, 3]
		});
	}, /toEqual/u);
	expect(new Map([
		[
			"k",
			{ "v": 1 }
		]
	])).toEqual(new Map([
		[
			"k",
			{ "v": 1 }
		]
	]));
	fails(() => {
		expect(new Map([
			["k", 1]
		])).toEqual(new Map());
	}, /toEqual/u);
	fails(() => {
		expect(new Map([
			["k", 1]
		])).toEqual(new Map([
			["k", 2]
		]));
	});
	expect(new Set([
		1,
		{ "x": 2 }
	])).toEqual(new Set([
		{ "x": 2 },
		1
	]));
	fails(function() {
		expect(new Set([1])).toEqual(new Set([2]));
	});
	fails(function() {
		expect([1, 2]).toEqual({ "0": 1, "1": 2 });
	});
	fails(function() {
		expect(new Date(0)).toEqual(new Date(1));
	});
	expect(/a/gu).toEqual(/a/gu);
	expect({ "a": 1, "b": undefined }).toEqual({ "a": 1 });
	expect(new Point()).toEqual({ "x": 1 });

	// toStrictEqual: undefined properties and classes count
	expect({
		"a": [
			1,
			new Map([
				["k", 2]
			])
		]
	}).toStrictEqual({
		"a": [
			1,
			new Map([
				["k", 2]
			])
		]
	});
	fails(function() {
		expect({ "a": 1, "b": undefined }).toStrictEqual({ "a": 1 });
	}, /toStrictEqual/u);
	fails(function() {
		expect(new Point()).toStrictEqual({ "x": 1 });
	});
	expect(new Point()).toStrictEqual(new Point());
}
