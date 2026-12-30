/**
 * `@playwright/test`, as a test file run in the editor has it: Playwright's test API over the editor's node:test
 * (node-test.ts, so each test is told and traced as any other, and stepping and breakpoints work in it), with a `page`
 * per test that has a window of its own: the preview you have open, or the one it opens by going somewhere. The page and `expect` are packages/playwright's, handed over by the
 * debug worker (`__editorPlaywright`): they run in the worker, not stepped, and each op runs on the preview's page in
 * the shell (`playwright.run`).
 *
 * What's here: `test` (its `page`, `context` — whose `newPage` is another page, in a window of its own — `request` — the page's, a test's own HTTP requests, made by the shell — and
 * `browserName` fixtures, and its info), `.skip` (declared, or called in a test), `.fixme`, `.only`, `.describe` (`.skip`,
 * `.only`, `.serial`, `.parallel`, `.configure`), `beforeEach`, `afterEach`, `beforeAll`, `afterAll`, `step`, `info`;
 * `expect`; `test.setTimeout`, in a test for it (its hooks included, counted from its first) or outside one for the tests
 * after, as Playwright's, on the run's clock (node-test.ts). Not here: `test.extend` (fixtures of your own), `test.use`'s
 * options (accepted, unused), other browsers, contexts of a test's own making, and a default timeout: a test that never settles, with none set,
 * ends with the run.
 */
import nodeTest from "node:test";

/** The debug worker's (absent elsewhere): `page()` makes a page, and `expect`. */
const host = globalThis.__editorPlaywright;

/** What `npx playwright test` read of the config and was asked for (terminal/commands/playwright): its use.baseURL, a
 *  test's timeout, and the expression a test's title, its describes' first, has to match. */
const asked = JSON.parse(process.env["EDITOR_PLAYWRIGHT"] ?? "{}");
const wanted = asked.grep === undefined ? undefined : new RegExp(asked.grep, "u");
/** The describes being declared, outermost first. */
const within = [];

const outside = () => new Error("@playwright/test runs in the editor's debugger, against the preview you have open: there's no page here");

/** Each running test's fixtures, by its node:test context — its hooks and its body share one page. */
const fixtures = new WeakMap();
/** The test running now (they run one at a time): what `test.skip()` and `test.info()` in it are about. */
let current;
/** Whether a test's code is running, so `test.setTimeout` is about it, not the tests after. */
let running = false;
/** The timeout `test.setTimeout` set outside a test, for the tests declared after; none, or 0, is none. */
let timeout = asked.timeout;
/** Each test's time: when its first body (a hook's or its own) started, its timeout, and how to fail what's running. */
const clocks = new WeakMap();
// (the run's clock, as node-test.ts times a test: what `mock.timers` puts on the global later isn't it)
const { "setTimeout": later, "clearTimeout": cancel } = globalThis;

function fixturesOf(context) {
	let known = fixtures.get(context);

	if (known === undefined) {
		if (host === undefined) {
			throw outside();
		}

		const page = host.page({ "baseURL": asked.baseURL });

		const pages = [page];

		known = {
			"page": page,
			"context": {
				"newPage": async () => {
					pages.push(host.page({ "baseURL": asked.baseURL }));

					return pages.at(-1);
				},
				"pages": () => [...pages]
			},
			"request": page.request,
			"browserName": "chromium"
		};
		fixtures.set(context, known);
		// (its window, done with as the test ends; a failed test's left open, to look at)
		context.after?.(async () => {
			let failure;

			// (only the last window left stays open: its own page's, or the first it opened)
			for (const each of pages.toReversed()) {
				try {
					await host.release(each, context.passed === false);
				} catch (error) {
					failure ??= error;
				}
			}

			if (failure !== undefined) {
				throw failure;
			}
		});
	}

	return known;
}

/** A test's info, as Playwright gives a test its second argument. */
const infoOf = (context) => ({ "title": context.name ?? "", "annotations": [], "skip": (...args) => skip(...args) });

/** A Playwright test or hook body as node:test calls it: one argument (node:test takes two as a callback test), with
 *  the fixtures it destructures and the test's info. */
function wrapped(fn) {
	if (typeof fn !== "function") {
		return fn;
	}

	const given = timeout;

	return async (context) => {
		current = context;

		let clock = clocks.get(context);

		if (clock === undefined) {
			clock = { "started": Date.now(), "timeout": given };
			clocks.set(context, clock);
		}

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
				Promise.resolve().then(() => fn(fixturesOf(context), infoOf(context))).then(resolve, reject);
			});
		} finally {
			cancel(clock.timer);
			running = false;
		}
	};
}

/** `(title, details?, body)`, as Playwright declares a test or a hook, as node:test's arguments. */
function declared(title, details?, body?) {
	if (typeof title === "function") {
		return [wrapped(title)];
	}

	return [title, wrapped(typeof details === "function" ? details : body)];
}

// (said, rather than a test that asks for one passing without it)
function notYet(what) {
	throw new Error(`Not yet implemented: ${what}.`);
}

/** Skipped where it stops: in a test, Playwright's `test.skip()` (or `skip(condition, reason)`) ends it, skipped. */
class Skipped extends Error {}

function skip(condition = true, reason = undefined) {
	if (condition) {
		current?.skip(reason);

		throw new Skipped(reason ?? "skipped");
	}
}

function test(title, details?, body?) {
	if (wanted !== undefined && !wanted.test([...within, title].join(" "))) {
		return undefined;
	}

	return nodeTest.test(...declared(title, details, body));
}

/** `test.skip(title, body)` declares a skipped test; `test.skip()` / `test.skip(condition, reason)` in one skips it. */
test.skip = (title, details, body) => {
	if (typeof title === "string" && (typeof details === "function" || typeof body === "function")) {
		return nodeTest.test.skip(...declared(title, details, body));
	}

	return skip(title, details);
};
test.fixme = test.skip;
test.only = () => notYet("test.only");

// Three times as long to finish in, as Playwright's.
test.slow = (condition = true) => {
	const clock = running ? clocks.get(current) : undefined;

	if (condition && clock?.timeout > 0) {
		clock.timeout *= 3;
		clock.arm();
	}
};

test.setTimeout = (ms) => {
	const clock = running ? clocks.get(current) : undefined;

	if (clock === undefined) {
		timeout = ms;
	} else {
		clock.timeout = ms;
		clock.arm();
	}
};

test.use = () => notYet("test.use");
test.info = () => infoOf(current ?? {});
test.step = async (title, body) => body();
test.extend = () => {
	throw new Error("test.extend isn't here: the editor's @playwright/test has its page, context, request and browserName fixtures only");
};

function describe(title, body) {
	if (typeof title === "function") {
		return nodeTest.describe(title);
	}

	return nodeTest.describe(title, () => {
		within.push(title);

		try {
			return body();
		} finally {
			within.pop();
		}
	});
}

describe.skip = (title, body) => nodeTest.describe.skip(title, body);
describe.only = () => notYet("test.describe.only");
describe.serial = () => notYet("test.describe.serial");
describe.parallel = describe;
describe.configure = () => notYet("test.describe.configure");
test.describe = describe;

test.beforeEach = (title, body?) => nodeTest.beforeEach(declared(title, body).at(-1));
test.afterEach = (title, body?) => nodeTest.afterEach(declared(title, body).at(-1));
test.beforeAll = (title, body?) => nodeTest.before(declared(title, body).at(-1));
test.afterAll = (title, body?) => nodeTest.after(declared(title, body).at(-1));

const expect = host?.expect ?? (() => {
	throw outside();
});

export const devices = {};
export const defineConfig = (config) => config;

export default test;
export { expect, test };
