import type { Locator as TheirLocator, expect as theirs } from "playwright/test";
import type { Locator } from "./locator";

// Playwright's own `expect` (page-script.ts's expectModule), given what it takes from playwright-core: what's of a page or
// a locator it asks them (`_expect`), which Playwright's page script answers.

const ASSERTION_TIMEOUT = 5000;
const FRAMES = 50;
// (the runner's own, whatever a test's mocked clock puts on the global later)
const { "setTimeout": later, "clearTimeout": cancel } = globalThis;
const now = (): number => performance.now();

// (Playwright's types know its own locator, not this package's)
type OfLocator = (actual: Locator, message?: string) => ReturnType<typeof theirs<TheirLocator>>;
type Expect = OfLocator & { "soft": OfLocator } & typeof theirs;

/** What a test gives its assertions: a config's `expect`, when its time is up, and what to do with a soft one's failure. */
export interface Expecting {
	"timeout"?: number;
	"toPass"?: { "timeout"?: number; "intervals"?: number[] };
	/** How long the test has left, of how long in all; neither with no time of its own. */
	"time"?: () => { "left": number; "timeout": number } | undefined;
	"soft"?: (error: Error) => void;
}

interface Library { "expect": Expect; "mergeExpects": (...expects: Expect[]) => Expect; "setExpectConfig": (config: object) => void; "parseAriaSnapshot": (yaml: unknown, text: string) => object }

const isString = (value: unknown): boolean => typeof value === "string" || value instanceof String;

function notYet(what: string): never {
	throw new Error(`Not yet implemented: ${what}.`);
}

/** `text` in `quote`s, as Playwright writes one. */
export function quoted(text: string, quote = "'"): string {
	return quote + JSON.stringify(text).slice(1, -1).replaceAll("\\\"", "\"").replaceAll(quote, `\\${quote}`) + quote;
}

interface Polled { "continuePolling": boolean; "result": unknown }

async function pollAgainstDeadline(callback: () => Promise<Polled>, deadline: number, intervals = [100, 250, 500, 1000]): Promise<{ "result": unknown; "timedOut": boolean }> {
	const until = Number.isFinite(deadline) && deadline > 0 ? deadline : Infinity;
	let result: unknown;

	for (let attempt = 0; now() < until; attempt += 1) {
		const { "promise": late, resolve } = Promise.withResolvers<void>();
		const timer = until === Infinity ? undefined : later(resolve, until - now());
		const polled = await Promise.race([Promise.resolve().then(callback), late]);

		cancel(timer);

		if (typeof polled !== "object") {
			break;
		}

		({ result } = polled);

		if (!polled.continuePolling) {
			return { "result": result, "timedOut": false };
		}

		const wait = intervals[Math.min(attempt, intervals.length - 1)] ?? 1000;

		if (now() + wait >= until) {
			break;
		}

		await new Promise((again) => {
			later(again, wait);
		});
	}

	return { "result": result, "timedOut": true };
}

// What of playwright-core its `expect` calls, and of Node what a run's worker hasn't: what its libraries ask as they load,
// and what an error is.
const CORE = {
	"assert": {},
	"constants": {},
	"module": { "builtinModules": [] },
	"os": { "release": () => "" },
	"process": { "argv": [], "cwd": () => "/", "env": {}, "platform": "linux", "version": "v24.0.0", "versions": {} },
	"stream": { "Stream": class {} },
	"tty": { "isatty": () => false },
	"util/types": { "isNativeError": (value: unknown) => value instanceof Error },
	// (for snapshots kept in files alone: what it's asked for says so as it's called)
	"fs": new Proxy({}, { "get": (own, name) => own[name] ?? (typeof name === "symbol" ? undefined : function() { notYet("a snapshot kept in a file"); }) }),
	"playwright-core/lib/coreBundle": {
		"iso": {
			"isString": isString,
			"isRegExp": (value: unknown) => value instanceof RegExp || Object.prototype.toString.call(value) === "[object RegExp]",
			"isURLPattern": (value: unknown) => typeof globalThis.URLPattern === "function" && value instanceof globalThis.URLPattern,
			"isTextualMimeType": (type: string) => /^(?:text\/|application\/(?:json|(?:x-)?javascript|xml|ecmascript|graphql|x-www-form-urlencoded|.*?\+(?:json|xml))|image\/svg)/u.test(type),
			"assertionAbortedMessage": (reason: unknown) => `The assertion was aborted${reason === undefined ? "" : `: ${reason instanceof Error ? reason.message : String(reason)}`}`,
			"asLocatorDescription": (_: string, selector: string) => selector,
			"constructURLBasedOnBaseURL": (base: string | undefined, url: string) => URL.parse(url, base)?.href ?? url,
			"urlMatches": (_: string | undefined, url: string, matches: (url: URL) => boolean) => matches(new URL(url)),
			"escapeWithQuotes": quoted,
			"escapeTemplateString": (text: string) => text.replaceAll("\\", "\\\\").replaceAll("`", "\\`").replaceAll("${", "\\${"),
			"monotonicTime": now,
			"pollAgainstDeadline": pollAgainstDeadline,
			"getMimeTypeForPath": () => notYet("a snapshot kept in a file")
		},
		"utils": {
			"captureRawStack": () => {
				const { stackTraceLimit } = Error;

				Error.stackTraceLimit = FRAMES;

				const { stack = "" } = new Error("where it's asked");

				Error.stackTraceLimit = stackTraceLimit;

				return stack.split("\n").filter((line) => /^\s+at /u.test(line));
			},
			// (its frames are kept as they're written)
			"parseStackFrame": (frame: string) => frame,
			"stringifyStackFrames": (frames: string[]) => frames,
			"currentZone": () => ({ "with": () => ({ "run": (work: () => unknown) => work() }) }),
			"existsAsync": async () => notYet("a snapshot kept in a file")
		}
	},
	"playwright-core/lib/utilsBundle": { "colors": new Proxy({}, { "get": () => String }) }
};

let parseAriaSnapshot: Library["parseAriaSnapshot"];

/** Playwright's `expect` made of `library`, and `expecting`, which says what the test running gives its assertions. */
export function expectOf(library: (core: object) => object): { "expect": Expect; "mergeExpects": Library["mergeExpects"]; "expecting": (given: Expecting) => void } {
	const { expect, mergeExpects, setExpectConfig, ...rest } = library(CORE) as Library;

	({ parseAriaSnapshot } = rest);

	return {
		"expect": expect,
		"mergeExpects": mergeExpects,
		"expecting": ({ timeout, toPass, time, soft }) => {
			setExpectConfig({
				"timeout": timeout,
				"toPass": toPass,
				"updateSnapshots": "none",
				"filteredStackTrace": (frames: string[]) => frames,
				"testInfo": {
					"_addStep": () => ({
						"complete": ({ softError }: { "softError"?: Error }) => {
							if (softError !== undefined) {
								soft?.(softError);
							}
						}
					}),
					"_deadline": () => {
						const given = time?.();

						return given === undefined ? { "deadline": Infinity, "timeout": 0 } : { "deadline": now() + given.left, "timeout": given.timeout };
					},
					"_resolveSnapshotPaths": () => notYet("a snapshot kept in a file")
				}
			});
		}
	};
}

/** What an assertion asks of an element, or of a page (Playwright's names for each: `to.have.text`…). */
export interface Asked { "expression": string; "isNot": boolean; "expectedText"?: { "string"?: string; "regexSource"?: string; "regexFlags"?: string; "ignoreCase"?: boolean }[]; [option: string]: unknown }

/** What the page answers: what it read, of what (nothing there, if it doesn't say), or why it can't be asked that. */
export interface Found { "matches"?: boolean; "received"?: { "value"?: unknown }; "resolved"?: string; "refused"?: string }

/** `ask` until it's answered as `asked` wants, or its time is up, as Playwright's `_expect` answers its matchers. */
export async function expecting(ask: (asked: Asked) => Promise<Found>, waitingFor: string | undefined, expression: string, { timeout = ASSERTION_TIMEOUT, signal, title, ...given }: { "isNot"?: boolean; "timeout"?: number; "signal"?: AbortSignal; "title"?: string; [option: string]: unknown }): Promise<object> {
	const asked: Asked = { ...given, "expression": expression, "isNot": given.isNot === true };
	const until = timeout > 0 ? now() + timeout : Infinity;
	// (what it found, each with how often in a row, as Playwright's call log has it)
	const seen: { "found": string; "times": number }[] = [];
	const log = () => [
		`  - ${[title, waitingFor].filter((part) => part !== undefined).join(" ")}${timeout > 0 ? ` with timeout ${String(timeout)}ms` : ""}`,
		...waitingFor === undefined ? [] : [`  - waiting for ${waitingFor}`],
		...seen.map(({ found, times }) => `    ${times === 1 ? "-" : `${String(times)} ×`} ${found}`)
	];

	// (a snapshot is written as YAML, and asked of a page as what it says)
	if (expression === "to.match.aria" && typeof given["expectedValue"] === "string" && given["expectedValue"] !== "") {
		try {
			asked["expectedValue"] = parseAriaSnapshot(await import("yaml"), given["expectedValue"]);
		} catch (error) {
			return { "matches": asked.isNot, "errorMessage": `Error: ${(error as Error).message}`, "log": log().slice(0, 1) };
		}
	}

	let last: { "received"?: Found["received"]; "errorMessage"?: string };

	for (let attempt = 0; ; attempt += 1) {
		try {
			const { matches, received, refused, resolved } = await ask(asked);

			// (what won't put itself right, however often it's asked: a locator that finds two, a list that isn't one)
			if (refused !== undefined) {
				return { "matches": asked.isNot, "errorMessage": `Error: ${refused}`, "log": log() };
			}

			if (matches !== asked.isNot) {
				return { "matches": matches };
			}

			last = { "received": received, "errorMessage": resolved === undefined ? "Error: element(s) not found" : undefined };

			if (resolved !== undefined) {
				const value = expression === "to.match.aria" ? (received?.value as { "raw": string }).raw : received?.value;
				const found = resolved + (Array.isArray(value) ? "" : `\n      - unexpected value "${String(value)}"`);

				if (seen.at(-1)?.found === found) {
					seen.at(-1).times += 1;
				} else {
					seen.push({ "found": found, "times": 1 });
				}
			}
		} catch (error) {
			// (a page on its way elsewhere is asked again)
			last = { "errorMessage": String(error) };
		}

		if (signal?.aborted === true) {
			return { "matches": asked.isNot, "errorMessage": `Error: ${CORE["playwright-core/lib/coreBundle"].iso.assertionAbortedMessage(signal.reason)}` };
		}

		if (now() >= until) {
			return { "matches": asked.isNot, ...last, "timedOut": true, "log": log() };
		}

		await new Promise((resolve) => {
			later(resolve, Math.min([20, 50, 100, 100][attempt] ?? 500, Math.max(0, until - now())));
		});
	}
}
