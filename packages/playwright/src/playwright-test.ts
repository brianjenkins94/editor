/**
 * `@playwright/test`, as a test file run in the editor has it: Playwright's test API over the editor's node:test
 * (node-test.ts, so each test is told and traced as any other, and stepping and breakpoints work in it), with a `page`
 * per test that has a window of its own: the preview you have open, or the one it opens by going somewhere. The page and `expect` are packages/playwright's, handed over by the
 * debug worker (`__editorPlaywright`): they run in the worker, not stepped, and each op runs on the preview's page in
 * the shell (`playwright.run`).
 *
 * What's here: `test` (its `page`, `context` — whose `newPage` is another page, in a window of its own — `request` — the page's, a test's own HTTP requests, made by the shell — and
 * `browserName` fixtures, its options, and its info), `.skip` (declared, or called in a test or for a describe), `.fixme`, `.only`
 * (of its file's tests), `.use`, `.describe` (`.skip`, `.only`, `.serial`, `.parallel`, `.configure`), `beforeEach`, `afterEach`,
 * `beforeAll`, `afterAll`, `step`, `info`; `expect`; `devices`; `test.setTimeout`, in a test for it (its hooks included, counted
 * from its first) or outside one for its describe's tests, or its file's, as Playwright's, on the run's clock (node-test.ts).
 * Not here: `test.extend` (fixtures of your own), retries, other browsers, contexts of a test's own making, and a default timeout: a test that
 * never settles, with none set, ends with the run.
 */
import nodeTest from "node:test";

/** The debug worker's (absent elsewhere): `page()` makes a page, and `expect`. */
const host = globalThis.__editorPlaywright;

/** What `npx playwright test` read of the config and was asked for (terminal/commands/playwright): its `use`, a
 *  test's timeout, and the expression a test's title, its describes' first, has to match. */
const asked = JSON.parse(process.env["EDITOR_PLAYWRIGHT"] ?? "{}");
const wanted = asked.grep === undefined ? undefined : new RegExp(asked.grep, "u");
/** What a describe, or the file, gives the tests in it, wherever in it that's written: its options, a time, whether they're
 *  skipped, and whether one that fails is the last to run. */
const scopeIn = (title, parent) => ({ "title": title, "parent": parent, "use": {}, "timeout": undefined, "skips": [], "serial": false, "failed": false });
/** The one being declared. */
let scope = scopeIn(undefined, undefined);
/** Each test's, by its name with its describes', as its hooks are called with it. */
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
// (Playwright's own first: a light page, 1280 by 720)
const optionsIn = (from) => Object.assign({ "colorScheme": "light", "viewport": { "width": 1280, "height": 720 } }, asked.use, ...outward(from).map((each) => each.use).reverse());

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

/** Each running test's fixtures, by its node:test context — its hooks and its body share one page. */
const fixtures = new WeakMap();
/** The test running now (they run one at a time): what `test.skip()` and `test.info()` in it are about. */
let current;
/** Whether a test's code is running, so `test.setTimeout` is about it, not the tests after. */
let running = false;
/** Each test's time: when its first body (a hook's or its own) started, its timeout, and how to fail what's running. */
const clocks = new WeakMap();
// (the run's clock, as node-test.ts times a test: what `mock.timers` puts on the global later isn't it)
const { "setTimeout": later, "clearTimeout": cancel } = globalThis;

function fixturesOf(context, from) {
	let known = fixtures.get(context);

	if (known === undefined) {
		if (host === undefined) {
			throw outside();
		}

		const options = optionsIn(from);

		sayUnmet(options);

		const page = host.page(options);

		const pages = [page];

		known = {
			...options,
			"page": page,
			"context": {
				"newPage": async () => {
					pages.push(host.page(options));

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

	const declaredIn = scope;

	return async (context) => {
		// (a hook's is its test's, which may be in a describe of its own)
		const from = scopes.get(context.fullName) ?? declaredIn;
		const reason = stopped(from);

		if (reason !== undefined) {
			context.skip?.(reason);

			return undefined;
		}

		current = context;

		let clock = clocks.get(context);

		if (clock === undefined) {
			clock = { "started": Date.now(), "timeout": outward(from).find((each) => each.timeout !== undefined)?.timeout ?? asked.timeout };
			clocks.set(context, clock);
			context.after?.(() => {
				if (context.passed === false) {
					outward(from).forEach((each) => { each.failed = true; });
				}
			});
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
				Promise.resolve().then(() => fn(fixturesOf(context, from), infoOf(context))).then(resolve, reject);
			});
		} finally {
			cancel(clock.timer);
			running = false;
		}
	};
}

/** Why a test in `from` doesn't run: its describe skips it, or another in its serial one failed. */
function stopped(from) {
	const options = { "browserName": "chromium", ...optionsIn(from) };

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

function declare(as, title, details?, body?) {
	const titles = [...titlesIn(scope), title];

	if (wanted !== undefined && !wanted.test(titles.filter((each) => each !== UNNAMED).join(" "))) {
		return undefined;
	}

	scopes.set(titles.join(" > "), scope);

	return as(...declared(title, details, body));
}

const test = (title, details?, body?) => declare(nodeTest.test, title, details, body);

/** `test.skip(title, body)` declares a skipped test; `test.skip()` / `test.skip(condition, reason)` in one skips it, and
 *  outside one its describe's. */
test.skip = (title, details, body) => {
	if (typeof title === "string" && (typeof details === "function" || typeof body === "function")) {
		return declare(nodeTest.test.skip, title, details, body);
	}

	if (!running) {
		scope.skips.push({ "condition": title ?? true, "reason": details });

		return undefined;
	}

	return skip(title, details);
};
test.fixme = test.skip;
test.only = (title, details, body) => {
	nodeTest["onlyOnly"]();

	return declare(nodeTest.test.only, title, details, body);
};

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
		scope.timeout = ms;
	} else {
		clock.timeout = ms;
		clock.arm();
	}
};

test.use = (options) => { Object.assign(scope.use, options); };
test.info = () => infoOf(current ?? {});
test.step = async (title, body) => body();
test.extend = () => {
	throw new Error("test.extend isn't here: the editor's @playwright/test has its page, context, request and browserName fixtures only");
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
		if (retries > 0) {
			notYet("test.describe.configure's retries");
		}

		scope.serial = mode === undefined ? scope.serial : mode === "serial";
		scope.timeout = timeout ?? scope.timeout;
	}
});

test.describe = describe;

test.beforeEach = (title, body?) => nodeTest.beforeEach(declared(title, body).at(-1));
test.afterEach = (title, body?) => nodeTest.afterEach(declared(title, body).at(-1));
test.beforeAll = (title, body?) => nodeTest.before(declared(title, body).at(-1));
test.afterAll = (title, body?) => nodeTest.after(declared(title, body).at(-1));

const expect = host?.expect ?? (() => {
	throw outside();
});

export const devices = host?.devices ?? {};
export const defineConfig = (config) => config;

export default test;
export { expect, test };
