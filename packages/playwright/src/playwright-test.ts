/**
 * `@playwright/test`, as a test file run in the editor has it: Playwright's test API over the editor's node:test
 * (node-test.ts, so each test is told and traced as any other, and stepping and breakpoints work in it), with a `page`
 * per test that has a window of its own: the preview you have open, or the one it opens by going somewhere. The page and
 * `expect`, Playwright's own, are packages/playwright's, handed over by the debug worker (`__editorPlaywright`): they run
 * in the worker, not stepped, and each op runs on the preview's page in the shell (`playwright.run`).
 *
 * What's here: `test`, its fixtures (`page`, `context`, `request` — a test's own HTTP requests, made by the shell —
 * `browser`, `browserName`, its options, and `test.extend`'s, a test's or the file's), and its info; `.skip`, `.fixme`,
 * `.only` (of its file's tests), `.slow`, `.use`, `.describe` (`.skip`, `.only`, `.serial`, `.parallel`, `.configure`),
 * `beforeEach`, `afterEach`, `beforeAll`, `afterAll`, `step`, `info`; `expect`; `devices`; retries, each test's its own;
 * `test.setTimeout`, in a test for it (its hooks included, counted from its first) or outside one for its describe's tests,
 * or its file's, on the run's clock (node-test.ts).
 * Not here: `test.fail`, other browsers, a worker of its own for what runs after a failure (the file's variables and its
 * `beforeAll` are as they were left), and a default timeout: a test that never settles, with none set, ends with the run.
 */
import nodeTest from "node:test";

import { chromium } from "playwright";

/** The debug worker's (absent elsewhere): `page()` makes a page, and `expect`. */
const host = globalThis.__editorPlaywright;

/** What `npx playwright test` read of the config and was asked for (terminal/commands/playwright): its `use`, a
 *  test's timeout, and the expression a test's title, its describes' first, has to match. */
const asked = JSON.parse(process.env["EDITOR_PLAYWRIGHT"] ?? "{}");
const wanted = asked.grep === undefined ? undefined : new RegExp(asked.grep, "u");
/** What a describe, or the file, gives the tests in it, wherever in it that's written: its options, a time, whether they're
 *  skipped, and whether one that fails is the last to run. */
const scopeIn = (title, parent) => ({ "title": title, "parent": parent, "use": {}, "timeout": undefined, "retries": undefined, "skips": [], "serial": false, "failed": false });
/** The one being declared. */
let scope = scopeIn(undefined, undefined);
/** Each test's, and the fixtures it's declared with, by its name with its describes', as its hooks are called with it. */
const scopes = new Map();

/** `from` and what it's in, out to the file. */
function outward(from) {
	const each = [];

	for (let at = from; at !== undefined; at = at.parent) {
		each.push(at);
	}

	return each;
}

/** (as node:test names one with no title) */
const UNNAMED = "<anonymous>";
const titlesIn = (from) => outward(from).map((each) => each.title).filter((title) => title !== undefined).reverse();
// (a fixture's value beside how it is, not a value that's a list)
const isTold = (entry) => Array.isArray(entry) && typeof entry[1] === "object" && ["scope", "auto", "option", "timeout", "title", "box"].some((name) => name in (entry[1] ?? {}));

/** `fixtures`, and `given`'s over them, as `test.extend` and `test.use` take them: a value, or a function that makes one, on
 *  its own or with what it is. An option's is the config's, where that has one. */
function withFixtures(fixtures, given: Record<string, any>) {
	const all = new Map<string, any>(fixtures);

	for (const [name, entry] of Object.entries(given)) {
		const [value, own] = isTold(entry) ? entry : [entry, {}];
		const before = all.get(name);

		all.set(name, {
			"scope": before?.scope ?? "test",
			"auto": before?.auto ?? false,
			...own,
			"name": name,
			"value": own.option === true && name in (asked.use ?? {}) ? asked.use[name] : value,
			"before": before
		});
	}

	return all;
}

/** Playwright's own options: what a page is made with, among them. */
const OPTIONS = ["acceptDownloads", "actionTimeout", "baseURL", "browserName", "bypassCSP", "channel", "clientCertificates", "colorScheme", "connectOptions", "contextOptions", "defaultBrowserType", "deviceScaleFactor", "extraHTTPHeaders", "geolocation", "hasTouch", "headless", "httpCredentials", "ignoreHTTPSErrors", "isMobile", "javaScriptEnabled", "launchOptions", "locale", "navigationTimeout", "offline", "permissions", "proxy", "screenshot", "serviceWorkers", "storageState", "testIdAttribute", "timezoneId", "trace", "userAgent", "video", "viewport"];
// (Playwright's own: a light page, 1280 by 720)
const DEFAULTS = { "browserName": "chromium", "colorScheme": "light", "viewport": { "width": 1280, "height": 720 } };

/** `fixtures` as a test in `from` has them, `test.use`'s over them. */
const inUse = new WeakMap();

function fixturesIn(from, fixtures) {
	const known = inUse.get(from) ?? new Map();

	inUse.set(from, known);

	if (!known.has(fixtures)) {
		known.set(fixtures, outward(from).reverse().reduce((all, { use }) => withFixtures(all, use), fixtures));
	}

	return known.get(fixtures);
}

/** What of a test's options its page isn't, said once each: a test that needs one fails for another reason. */
const said = new Set();

function sayUnmet(options) {
	const names = host.unmet?.(options).filter((name) => !said.has(name)) ?? [];

	if (names.length > 0) {
		names.forEach((name) => said.add(name));
		console.warn(`Not here, so a test's page is as it would be without: ${names.join(", ")}.`);
	}
}

const outside = () => new Error("@playwright/test runs in the editor's debugger, against the preview you have open: there's no page here");

/** Each running test, by its node:test context: its hooks and its body share its fixtures. */
const underway = new WeakMap();
/** The test running now (they run one at a time): what `test.skip()` and `test.info()` in it are about. */
let current;
/** Whether a test's code is running, so `test.setTimeout` is about it, not the tests after. */
let running = false;
/** Each test's time: when its first body (a hook's or its own) started, its timeout, and how to fail what's running. */
const clocks = new WeakMap();
// (the run's clock, as node-test.ts times a test: what `mock.timers` puts on the global later isn't it)
const { "setTimeout": later, "clearTimeout": cancel } = globalThis;

/** What's made of fixtures, by which it is, and how each is let go of: a test's own, or the file's (Playwright's worker's). */
const making = () => ({ "made": new Map(), "undo": [] });
const ofFile = making();

/** Everything made let go of, the last first; the first of them that fails, if one does. */
async function letGo({ made, undo }) {
	let failure;

	made.clear();

	for (const each of undo.splice(0).reverse()) {
		try {
			await each();
		} catch (error) {
			failure ??= error;
		}
	}

	return failure;
}

nodeTest.after(async () => {
	const failure = await letGo(ofFile);

	if (failure !== undefined) {
		throw failure;
	}
});

/** The names a function's first argument takes apart, as Playwright reads which fixtures to make. */
function namesIn(fn) {
	const text = String(fn).replaceAll(/\/\*[^]*?\*\/|\/\/.*/gu, "");
	// (an async one is compiled for its awaits to be stepped, runtime.ts: its arguments are taken apart by the generator in it)
	const compiled = /^[^{]*(?:=>|\{\s*return)\s*__awaiter\([^{]*?function\s*\*\s*\(\s*/u.exec(text)?.[0];
	const given = compiled !== undefined ? text.slice(compiled.length) : text.slice(/^\s*(?:async\b\s*)?(?:function\b\s*)?[\w$]*\s*\(?\s*/u.exec(text)[0].length);

	if (fn.length === 0 && !given.startsWith("{")) {
		return [];
	}

	if (!given.startsWith("{")) {
		if (given.startsWith(")")) {
			return [];
		}

		throw new Error(`First argument must use the object destructuring pattern: ${/^[^,)=]*/u.exec(text.slice(text.indexOf("(") + 1))[0].trim()}`);
	}

	const names = [""];
	let depth = 0;

	for (const character of given) {
		depth += "{[(".includes(character) ? 1 : "}])".includes(character) ? -1 : 0;

		if (depth === 0) {
			break;
		}

		if (depth === 1 && character === ",") {
			names.push("");
		} else {
			names.push(names.pop() + character);
		}
	}

	return names.map((name) => name.replace(/^\{/u, "").split(/[:=]/u)[0].trim()).filter((name) => name !== "");
}

/** What `fn` takes of `running`'s fixtures; one that's made over another of its name takes the one before. */
async function takenBy(fn, running, own = undefined) {
	const taken = {};

	for (const name of own?.needs ?? namesIn(fn)) {
		const fixture = name === own?.name ? own.before : running.fixtures.get(name);

		if (fixture === undefined) {
			throw new Error(`Test has unknown parameter "${name}".`);
		}

		taken[name] = await made(fixture, running);
	}

	return taken;
}

function made(fixture, running) {
	const { "made": known, undo } = fixture.scope === "worker" ? ofFile : running;

	if (!known.has(fixture)) {
		known.set(fixture, make(fixture, running, undo));
	}

	return known.get(fixture);
}

/** A fixture's value: made by its function until it calls `use`, and let go of by the rest of it. */
async function make(fixture, running, undo) {
	if (typeof fixture.value !== "function") {
		return fixture.value;
	}

	if (running.hook === true && ["context", "page"].includes(fixture.name)) {
		throw new Error("\"context\" and \"page\" fixtures are not supported in \"beforeAll\" and \"afterAll\" since they are created on a per-test basis.\nIf you would like to reuse a single page between tests, create context manually with browser.newContext().");
	}

	const taken = await takenBy(fixture.value, running, fixture);
	let done;
	const over = new Promise((resolve) => { done = resolve; });

	return new Promise((resolve, reject) => {
		let used = false;
		const whole = (async () => fixture.value(taken, async (value) => {
			used = true;
			undo.push(async () => {
				done();
				await whole;
			});
			resolve(value);
			await over;
		}, running.info))();

		whole.then(() => {
			if (!used) {
				reject(new Error(`use() was not called in fixture "${fixture.name}"`));
			}
		}, reject);
	});
}

/** Playwright's own fixtures. */
const BUILT_IN = withFixtures(new Map(), {
	...Object.fromEntries(OPTIONS.map((name) => [name, [DEFAULTS[name], { "option": true }]])),
	"browser": [async (_given, use) => {
		const browser = await chromium.launch();
		const { newContext } = browser;

		// (a page made of it is as the config has a test's)
		browser.newContext = async (options) => newContext({ ...DEFAULTS, ...asked.use, ...options });
		await use(browser);
		await browser.close();
	}, { "scope": "worker", "title": "browser", "needs": [] }],
	"context": [async (given, use, info) => {
		if (host === undefined) {
			throw outside();
		}

		const options = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined));
		const pages = [];
		const { join, ...routing } = host.contextRoutes();
		let failure;

		sayUnmet(options);
		await use({
			"newPage": async () => {
				const page = host.page(options);

				pages.push(page);
				await join(page);

				return page;
			},
			"pages": () => [...pages],
			...routing
		});

		// (their windows, done with as the test ends; a failed test's left open, to look at: only the last window left stays, its
		// own page's, or the first it opened)
		for (const each of pages.toReversed()) {
			try {
				await host.release(each, info.status === "failed" && isLastTime());
			} catch (error) {
				failure ??= error;
			}
		}

		if (failure !== undefined) {
			throw failure;
		}
	}, { "scope": "test", "needs": OPTIONS }],
	"page": async ({ context }, use) => { await use(await context.newPage()); },
	"request": async ({ page }, use) => { await use(page.request); }
});

const retriesIn = (from) => outward(from).find((each) => each.retries !== undefined)?.retries ?? asked.retries ?? 0;
/** Whether the test running isn't run again, should it fail. */
const isLastTime = () => (current.retry ?? 0) >= retriesIn(scopes.get(current.fullName)?.scope);

nodeTest["retrying"]((name) => retriesIn(scopes.get(name)?.scope));

/** A test's info, as Playwright gives a test its second argument. */
function infoOf(context, from, running) {
	const timeout = () => clocks.get(context)?.timeout ?? 0;

	return {
		"title": context.name ?? "",
		"titlePath": [...titlesIn(from).filter((title) => title !== UNNAMED), context.name ?? ""],
		"annotations": [],
		"retry": context.retry ?? 0,
		"repeatEachIndex": 0,
		"workerIndex": 0,
		"parallelIndex": 0,
		"project": { "name": asked.name ?? "", "use": { ...DEFAULTS, ...asked.use }, "retries": asked.retries ?? 0 },
		"expectedStatus": "passed",
		get "status"() { return context.passed === false || running.failures.length > 0 ? "failed" : "passed"; },
		get "errors"() { return [...running.failures]; },
		get "error"() { return running.failures[0]; },
		get "timeout"() { return timeout(); },
		"setTimeout": (ms) => { test.setTimeout(ms); },
		"skip": (...args) => skip(...args),
		"fixme": (...args) => skip(...args),
		"slow": (...args) => { test.slow(...args); }
	};
}

/** What's running for `context`: the fixtures it has, what's made of them, and what has failed so far. */
function runningFor(context, from, fixtures) {
	let running = underway.get(context);

	if (running === undefined) {
		running = { ...making(), "fixtures": fixturesIn(from, fixtures), "failures": [], "hook": context.after === undefined };
		running.info = infoOf(context, from, running);
		underway.set(context, running);
		context.after?.(async () => {
			const failure = await letGo(running) ?? softly(running);

			// (its last time over: one that's run again isn't yet a failure to stop a serial describe at)
			if ((context.passed === false || failure !== undefined) && isLastTime()) {
				outward(from).forEach((each) => { each.failed = true; });
			}

			if (failure !== undefined) {
				throw failure;
			}
		});
	}

	return running;
}

/** What a test's soft assertions come to as it ends: one failure, saying each. */
function softly({ soft = [] }) {
	return soft.length > 1 ? Object.assign(soft[0], { "message": soft.map(({ message }) => message).join("\n\n") }) : soft[0];
}

/** A Playwright test or hook body as node:test calls it: one argument (node:test takes two as a callback test), with
 *  the fixtures it destructures and the test's info. */
function wrapped(fn, fixtures) {
	if (typeof fn !== "function") {
		return fn;
	}

	const declaredIn = scope;

	return async (context) => {
		// (a hook's is its test's, which may be in a describe of its own, and have more fixtures)
		const { "scope": from, "fixtures": has } = scopes.get(context.fullName) ?? { "scope": declaredIn, "fixtures": fixtures };
		const reason = stopped(from);

		if (reason !== undefined) {
			context.skip?.(reason);

			return undefined;
		}

		current = context;

		const ran = runningFor(context, from, has);
		let clock = clocks.get(context);

		if (clock === undefined) {
			clock = { "started": Date.now(), "timeout": outward(from).find((each) => each.timeout !== undefined)?.timeout ?? asked.timeout };
			clocks.set(context, clock);
		}

		host?.expecting?.({
			...asked.expect,
			"time": () => (clock.timeout > 0 ? { "left": clock.started + clock.timeout - Date.now(), "timeout": clock.timeout } : undefined),
			"soft": (error) => {
				ran.failures.push(error);
				(ran.soft ??= []).push(error);
			}
		});
		running = true;

		try {
			return await new Promise(function(resolve, reject) {
				clock.arm = function() {
					cancel(clock.timer);

					if (typeof clock.timeout === "number" && clock.timeout > 0) {
						clock.timer = later(() => reject(new Error(`Test timeout of ${clock.timeout}ms exceeded.`)), Math.max(0, clock.started + clock.timeout - Date.now()));
					}
				};

				clock.arm();
				(async () => {
					for (const fixture of ran.hook ? [] : ran.fixtures.values()) {
						if (fixture.auto) {
							await made(fixture, ran);
						}
					}

					return fn(await takenBy(fn, ran), ran.info);
				})().then(resolve, reject);
			});
		} catch (error) {
			if (!(error instanceof Skipped)) {
				ran.failures.push(error);
			}

			throw error;
		} finally {
			cancel(clock.timer);
			running = false;

			// (a hook of all of them has nothing after it to let go of what it took)
			if (ran.hook) {
				const failure = await letGo(ran) ?? softly(ran);

				if (failure !== undefined) {
					// eslint-disable-next-line no-unsafe-finally -- its own failure, said after
					throw failure;
				}
			}
		}
	};
}

/** Why a test in `from` doesn't run: its describe skips it, or another in its serial one failed. */
function stopped(from) {
	const options = Object.fromEntries([...fixturesIn(from, BUILT_IN)].filter(([, { value }]) => typeof value !== "function").map(([name, { value }]) => [name, value]));

	for (const each of outward(from)) {
		for (const { condition, reason } of each.skips) {
			if (typeof condition === "function" ? condition(options) : condition) {
				return reason ?? "skipped";
			}
		}

		if (each.serial && each.failed) {
			return "one before it failed";
		}
	}

	return undefined;
}

/** `(title, details?, body)`, as Playwright declares a test or a hook, as node:test's arguments. */
function declared(fixtures, title, details?, body?) {
	if (typeof title === "function") {
		return [wrapped(title, fixtures)];
	}

	return [title, wrapped(typeof details === "function" ? details : body, fixtures)];
}

/** Skipped where it stops: in a test, Playwright's `test.skip()` (or `skip(condition, reason)`) ends it, skipped. */
class Skipped extends Error {}

function skip(condition = true, reason = undefined) {
	if (condition) {
		current?.skip(reason);

		throw new Skipped(reason ?? "skipped");
	}
}

function declare(as, fixtures, title, details?, body?) {
	const titles = [...titlesIn(scope), title];

	if (wanted !== undefined && !wanted.test(titles.filter((each) => each !== UNNAMED).join(" "))) {
		return undefined;
	}

	scopes.set(titles.join(" > "), { "scope": scope, "fixtures": fixtures });

	return as(...declared(fixtures, title, details, body));
}

// Three times as long to finish in, as Playwright's.
const slow = (condition = true) => {
	const clock = running ? clocks.get(current) : undefined;

	if (condition && clock?.timeout > 0) {
		clock.timeout *= 3;
		clock.arm();
	}
};

const setTimeoutOf = (ms) => {
	const clock = running ? clocks.get(current) : undefined;

	if (clock === undefined) {
		scope.timeout = ms;
	} else {
		clock.timeout = ms;
		clock.arm();
	}
};

/** A `describe` declared `as` node:test has it: `(title?, details?, body)`, its tests `serial` or each on its own. */
const describing = (as, serial = false) => (...given) => {
	const body = given.at(-1);
	const title = typeof given[0] === "string" ? given[0] : UNNAMED;
	const inside = () => {
		const outer = scope;

		scope = scopeIn(title, outer);
		scope.serial = serial;

		try {
			return body();
		} finally {
			scope = outer;
		}
	};

	return as(title, inside);
};

const only = (title, body) => {
	nodeTest["onlyOnly"]();

	return nodeTest.describe.only(title, body);
};

const describe = Object.assign(describing(nodeTest.describe), {
	"skip": describing(nodeTest.describe.skip),
	"fixme": describing(nodeTest.describe.skip),
	"only": describing(only),
	"serial": Object.assign(describing(nodeTest.describe, true), { "only": describing(only, true) }),
	"parallel": Object.assign(describing(nodeTest.describe), { "only": describing(only) }),
	"configure": ({ mode, retries, timeout }) => {
		scope.retries = retries ?? scope.retries;
		scope.serial = mode === undefined ? scope.serial : mode === "serial";
		scope.timeout = timeout ?? scope.timeout;
	}
});

/** A `test` with `fixtures`. */
function testWith(fixtures) {
	const only = (title, details, body) => {
		nodeTest["onlyOnly"]();

		return declare(nodeTest.test.only, fixtures, title, details, body);
	};

	/** `test.skip(title, body)` declares a skipped test; `test.skip()` / `test.skip(condition, reason)` in one skips it, and
	 *  outside one its describe's. */
	const skipping = (title, details, body) => {
		if (typeof title === "string" && (typeof details === "function" || typeof body === "function")) {
			return declare(nodeTest.test.skip, fixtures, title, details, body);
		}

		if (!running) {
			scope.skips.push({ "condition": title ?? true, "reason": details });

			return undefined;
		}

		return skip(title, details);
	};
	const hook = (as) => (title, body?) => as(declared(fixtures, title, body).at(-1));

	return Object.assign((title, details?, body?) => declare(nodeTest.test, fixtures, title, details, body), {
		"skip": skipping,
		"fixme": skipping,
		"only": only,
		"slow": slow,
		"setTimeout": setTimeoutOf,
		"use": (options) => { Object.assign(scope.use, options); },
		"info": () => {
			if (current === undefined) {
				throw new Error("test.info() can only be called while test is running");
			}

			return underway.get(current).info;
		},
		"step": async (title, body) => body(),
		"extend": (given) => testWith(withFixtures(fixtures, given)),
		"describe": describe,
		"beforeEach": hook(nodeTest.beforeEach),
		"afterEach": hook(nodeTest.afterEach),
		"beforeAll": hook(nodeTest.before),
		"afterAll": hook(nodeTest.after),
		"fixtures": fixtures
	});
}

const test = testWith(BUILT_IN);

export const mergeTests = (...tests) => testWith(new Map(tests.flatMap((each) => [...each.fixtures])));

const expect = host?.expect ?? (() => {
	throw outside();
});

test["expect"] = expect;

export const mergeExpects = host?.mergeExpects;
export const devices = host?.devices ?? {};
export const defineConfig = (config) => config;

export default test;
export { chromium, expect, test };
