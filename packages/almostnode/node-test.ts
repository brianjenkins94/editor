/**
 * `node:test`, as a test file run in the editor has it: written in JavaScript and run by tsval as the program's own code
 * is (the debug worker serves it for `node:test`), so a test's awaits are the program's — on its deterministic event
 * loop — and stepping and breakpoints work in a test as anywhere. Tests run once the file has loaded, one at a time, in
 * the order they were declared; a test's subtests (`t.test`) as it calls them.
 *
 * Each test's start and end are told to the debug worker (`__editorTest`): what ran between them is that test's — its
 * hooks and subtests included — kept as a trace of the test on each file it ran (RUNNING.md, *Tests*).
 *
 * What's here: `test` (`it`), `describe` (`suite`), their `.skip`, `.todo` and `.only` (the only ones run, given `--test-only`, as node's), the
 * `skip`, `todo`, `only` and `timeout` options, `before`, `after`, `beforeEach`, `afterEach`, and a test's context: `name`, `fullName`,
 * `diagnostic`, `skip`, `todo`, `test`, `after`, `passed`, `assert` (node:assert) and `mock`. Callback tests (`(t, done)`)
 * too. The reporters `--test-reporter` names, each to its `--test-reporter-destination` (stdout, or a file, appended to, as
 * each test file is a run of its own): `spec`, the lines this prints, which it prints with none named, or a module whose
 * default export is an async generator of what to write, given the run's events, as silo's reporter.ts is. `mock`: `fn`, `method` (not `getter` or `setter`), `reset`, `restoreAll`, and `timers` (`enable` — setTimeout, setInterval, setImmediate, Date
 * — `tick`, `runAll`, `setTime`, `reset`), as node's are; the runner's own timers are the real ones, so a test's mocked
 * clock doesn't stop it. Not here: snapshots and concurrency — a test that never settles, with no `timeout`, ends with the
 * run. A `timeout` is the run's clock's, as the program's own time is: in the debugger, where the code runs many times
 * slower than in Node, a limit written for Node holds for what the test waits on, not for how long its code takes.
 */
import assert from "node:assert";
// (node:fs as the program has it, not util/fs: this is the program's own node:test, README.md, *Exceptions*)
// eslint-disable-next-line ts/no-restricted-imports
import * as fs from "node:fs";
import * as path from "node:path";
import * as url from "node:url";

/** The run's own timers and clock, as they are when this loads: what the runner itself waits with, mocked or not. */
// (bound: a browser's timers throw "Illegal invocation" when called on another object)
const real = { "setTimeout": globalThis.setTimeout.bind(globalThis), "clearTimeout": globalThis.clearTimeout.bind(globalThis), "setInterval": globalThis.setInterval.bind(globalThis), "clearInterval": globalThis.clearInterval.bind(globalThis), "setImmediate": globalThis.setImmediate?.bind(globalThis), "clearImmediate": globalThis.clearImmediate?.bind(globalThis), "Date": globalThis.Date };

/** The debug worker's (absent elsewhere): told each test's start and end, and the run's end. */
const tell = typeof globalThis.__editorTest === "function" ? globalThis.__editorTest : () => undefined;

/** What `mock.fn` and `mock.method` made, to restore and reset all at once. */
const made = [];

/** node:test's `mock.fn`: a function that keeps each call (`.mock.calls`), and runs `implementation` (else `original`). */
function fn(original = function () {}, implementation = original, options: { "times"?: number } = {}) {
	const calls = [];
	let current = implementation;
	const once = [];
	let restore = () => undefined;
	function mocked(...args) {
		const run = once.length > 0 ? once.shift() : current;
		const call = { "arguments": args, "this": this, "result": undefined, "error": undefined, "stack": new Error("mock call") };

		calls.push(call);

		try {
			call.result = new.target === undefined ? run.apply(this, args) : Reflect.construct(run, args, new.target);
		} catch (error) {
			call.error = error;

			throw error;
		} finally {
			if (options.times !== undefined && calls.length >= options.times) {
				current = original;
			}
		}

		return call.result;
	}

	mocked.mock = {
		"calls": calls,
		"callCount": () => calls.length,
		"mockImplementation": (next) => { current = next; },
		"mockImplementationOnce": (next) => { once.push(next); },
		"resetCalls": () => { calls.length = 0; },
		"restore": () => { restore(); },
		"_restoring": (how) => { restore = how; }
	};
	made.push(mocked);

	return mocked;
}

/** node:test's `mock.method`: `object[name]` a mock of itself (or of `implementation`), until it's restored. */
function method(object, name, implementation, options = {}) {
	const original = object[name];

	if (typeof original !== "function") {
		throw new TypeError(`The argument 'methodName' must be a method. Received ${String(name)}`);
	}

	const mocked = fn(original, implementation ?? original, options);
	const own = Object.getOwnPropertyDescriptor(object, name);

	object[name] = mocked;
	mocked.mock._restoring(() => {
		if (own === undefined) {
			delete object[name];
		} else {
			Object.defineProperty(object, name, own);
		}
	});

	return mocked;
}

/** node:test's mock timers: the APIs it's enabled for replaced by ones on a clock of its own, which only `tick`,
 *  `runAll` and `setTime` move; each timer due by then run, in the order it's due — one set as another runs, due within
 *  the same tick, too. */
const timers = (() => {
	let enabled;
	let now = 0;
	let next = 1;
	/** What's set: by id, each with when it's due, what it runs, and its interval if it repeats. */
	const queue = new Map();
	const set = (callback, delay, args, every?) => {
		const id = next;

		next += 1;
		const wait = Math.max(0, Number(delay) || 0);

		queue.set(id, { "id": id, "at": now + wait, "callback": callback, "args": args, "every": every === undefined ? undefined : Math.max(1, wait) });

		return id;
	};
	const clear = (id) => { queue.delete(typeof id === "object" && id !== null ? id.id : id); };
	/** A timer's handle, as node's mocked ones are: its id, and ref and unref doing nothing. */
	const handle = (id) => ({ "id": id, "ref": () => handle(id), "unref": () => handle(id), "hasRef": () => true, "refresh": () => handle(id), [Symbol.toPrimitive]: () => id });
	const due = () => [...queue.values()].filter((each) => each.at <= now).toSorted((one, other) => one.at - other.at || one.id - other.id)[0];
	const run = () => {
		for (let timer = due(); timer !== undefined; timer = due()) {
			if (timer.every === undefined) {
				queue.delete(timer.id);
			} else {
				timer.at += timer.every;
			}

			timer.callback(...timer.args);
		}
	};
	const fakes = {
		"setTimeout": (callback, delay, ...args) => handle(set(callback, delay, args)),
		"clearTimeout": clear,
		"setInterval": (callback, delay, ...args) => handle(set(callback, delay, args, delay)),
		"clearInterval": clear,
		"setImmediate": (callback, ...args) => handle(set(callback, 0, args)),
		"clearImmediate": clear
	};
	/** Date on the mocked clock: `new Date()` and `Date.now()` are its time; given a value, the real Date's. */
	function MockDate(...args) {
		if (!(this instanceof MockDate)) {
			return new real.Date(now).toString();
		}

		return Reflect.construct(real.Date, args.length === 0 ? [now] : args, new.target ?? MockDate);
	}

	Object.setPrototypeOf(MockDate, real.Date);
	MockDate.prototype = real.Date.prototype;
	MockDate.now = () => now;

	const names = { "setTimeout": ["setTimeout", "clearTimeout"], "setInterval": ["setInterval", "clearInterval"], "setImmediate": ["setImmediate", "clearImmediate"], "Date": ["Date"] };

	return {
		"enable": ({ "apis": apis = ["setInterval", "setTimeout", "setImmediate", "Date"], "now": at = 0 } = {}) => {
			if (enabled !== undefined) {
				throw Object.assign(new Error("MockTimers is already enabled!"), { "code": "ERR_INVALID_STATE" });
			}

			now = typeof at === "object" ? (at as Date).getTime() : Number(at);
			enabled = apis.flatMap((api) => names[api] ?? []);

			for (const name of enabled) {
				globalThis[name] = name === "Date" ? MockDate : fakes[name];
			}
		},
		"tick": (ms = 1) => {
			now += ms;
			run();
		},
		"runAll": () => {
			const last = Math.max(now, ...[...queue.values()].filter((each) => each.every === undefined).map((each) => each.at));

			now = last;
			run();
		},
		"setTime": (ms) => { now = ms; },
		"reset": () => {
			for (const name of enabled ?? []) {
				globalThis[name] = real[name];
			}

			enabled = undefined;
			queue.clear();
			now = 0;
		},
		[Symbol.dispose]: () => { timers.reset(); }
	};
})();

/** node:test's `mock`: functions and methods mocked, and timers. */
const mock = {
	"fn": fn,
	"method": method,
	"timers": timers,
	"reset": () => {
		for (const each of made) {
			each.mock.resetCalls();
			each.mock.restore();
		}

		made.length = 0;
		timers.reset();
	},
	"restoreAll": () => {
		for (const each of made) {
			each.mock.restore();
		}
	}
};

const hooks = () => ({ "before": [], "after": [], "beforeEach": [], "afterEach": [] });
/** The tests declared at the top of the file, and its suites: a tree. */
const root = { "kind": "suite", "name": "", "children": [], "hooks": hooks(), "parent": undefined };
/** The suite being declared now (a describe's body runs as it's declared). */
let declaring = root;
let scheduled = false;
/** Whether what's marked `only` is all that's run: asked for by the flag, or by a test library over this one. */
let onlyOnly = globalThis.process?.execArgv?.includes("--test-only") ?? false;
/** How many times over a test that fails is run, by its name: a test library's over this one to say. */
let retriesOf = (_name) => 0;
const counts = { "tests": 0, "pass": 0, "fail": 0, "skipped": 0, "todo": 0 };

// What --test-reporter and --test-reporter-destination name in the run's execArgv, in pairs, as node pairs them.
function namedIn(execArgv, flag) {
	return execArgv.flatMap((arg, at) => (arg.startsWith(flag + "=") ? [arg.slice(flag.length + 1)] : arg === flag && at + 1 < execArgv.length ? [execArgv[at + 1]] : []));
}

const reporting = (() => {
	const execArgv = globalThis.process?.execArgv ?? [];
	const names = namedIn(execArgv, "--test-reporter");
	const destinations = namedIn(execArgv, "--test-reporter-destination");

	return names.map((name, at) => ({ "name": name, "destination": destinations[at] ?? "stdout" }));
})();

// (the lines this prints are the spec reporter's, to stdout, as node's default is)
const spec = reporting.length === 0 || reporting.some((each) => each.name === "spec" && each.destination === "stdout");

if (reporting.some((each) => each.destination === "stderr" || (each.name === "spec" && each.destination !== "stdout"))) {
	throw new Error("Not yet implemented.");
}

// Each module reporter's events, as it asks for the next: what's pushed, in order, until the run's tests end.
function eventsOf() {
	const queued = [];
	let wake;
	let ended = false;

	const pushed = () => new Promise((resolve) => {
		wake = resolve;
	});

	return {
		"push": (event) => {
			queued.push(event);
			wake?.();
		},
		"end": () => {
			ended = true;
			wake?.();
		},
		"source": (async function *() {
			for (;;) {
				if (queued.length > 0) {
					yield queued.shift();
				} else if (ended) {
					return;
				} else {
					await pushed();
					wake = undefined;
				}
			}
		})()
	};
}

// (loaded as the run starts: each module reporter's events, as the run reports them)
let reporters = [];

const reportersOf = async () => Promise.all(reporting.filter((each) => each.name !== "spec").map(async ({ name, destination }) => {
	const loaded = await import(name.startsWith("file:") ? name : url.pathToFileURL(path.resolve(process.cwd(), name)).href);
	const reporter = loaded.default ?? loaded;
	const events = eventsOf();

	if (typeof reporter !== "function" || reporter.constructor.name !== "AsyncGeneratorFunction") {
		throw new Error("Not yet implemented.");
	}

	return {
		"push": events.push,
		"end": events.end,
		"drained": (async () => {
			for await (const chunk of reporter(events.source)) {
				if (destination === "stdout") {
					process.stdout.write(chunk);
				} else {
					fs.appendFileSync(path.resolve(process.cwd(), destination), chunk);
				}
			}
		})()
	};
}));

// An event, to each module reporter, as node's are: `test:start`, then `test:pass` or `test:fail`, a suite's too.
function report(type, titles, data = {}) {
	for (const each of reporters) {
		each.push({
			"type": type,
			"data": {
				"name": titles.at(-1),
				"nesting": titles.length - 1,
				"file": globalThis.process?.argv?.[1],
				...data
			}
		});
	}
}

// A test or a suite that came to `outcome`, as node's test:pass or test:fail says it: a skip's or a todo's reason, how
// long it took, and what it threw.
function ended(titles, outcome, began, type, { error, ...reasons }: { "error"?: unknown; [reason: string]: unknown } = {}) {
	report(outcome === "fail"
		? "test:fail"
		: "test:pass", titles, {
		...outcome in reasons
			? { [outcome]: reasons[outcome] }
			: {},
		"details": {
			"duration_ms": performance.now() - began,
			"type": type,
			...error === undefined
				? {}
				: { "error": error }
		}
	});
}

/** `(name?, options?, fn?)`, as node:test takes them. */
function parse(name, options, fn) {
	if (typeof name === "function") {
		return { "name": name.name || "<anonymous>", "options": {}, "fn": name };
	}

	if (typeof options === "function") {
		return { "name": name ?? "<anonymous>", "options": {}, "fn": options };
	}

	if (typeof name === "object" && name !== null) {
		return { "name": (typeof options === "function" ? options.name : "") || "<anonymous>", "options": name, "fn": options };
	}

	return { "name": name ?? "<anonymous>", "options": options ?? {}, "fn": fn };
}

function schedule() {
	if (!scheduled) {
		scheduled = true;
		tell("due");
		real.setTimeout(runAll, 0);
	}
}

function declare(kind, args, extra = {}) {
	const { name, options, fn } = parse(args[0], args[1], args[2]);
	const node = { "kind": kind, "name": String(name), "options": { ...options, ...extra }, "fn": fn, "children": [], "hooks": hooks(), "parent": declaring };

	declaring.children.push(node);

	if (kind === "suite" && typeof fn === "function" && node.options.skip === undefined && node.options.todo === undefined) {
		const outer = declaring;

		declaring = node;

		try {
			fn();
		} finally {
			declaring = outer;
		}
	}

	schedule();

	return Promise.resolve();
}

function test(...args) {
	return declare("test", args);
}

function describe(...args) {
	return declare("suite", args);
}

test.skip = (...args) => declare("test", args, { "skip": true });
test.todo = (...args) => declare("test", args, { "todo": true });
test.only = (...args) => declare("test", args, { "only": true });
describe.skip = (...args) => declare("suite", args, { "skip": true });
describe.todo = (...args) => declare("suite", args, { "todo": true });
describe.only = (...args) => declare("suite", args, { "only": true });

/** A hook on the suite being declared (the file's, at its top). */
const hook = (kind) => (fn) => {
	declaring.hooks[kind].push(fn);
};

/** The suites from the file's down to `suite`. */
function chain(suite) {
	const suites = [];

	for (let each = suite; each !== undefined; each = each.parent) {
		suites.unshift(each);
	}

	return suites;
}

/** Call `fn` as node:test does: with `done` when it takes two arguments, else awaited. */
function call(fn, context) {
	if (typeof fn !== "function") {
		return undefined;
	}

	if (fn.length >= 2) {
		return new Promise<void>((resolve, reject) => {
			fn(context, (error) => (error ? reject(error) : resolve()));
		});
	}

	return fn(context);
}

function print(depth, line) {
	if (spec) {
		console.log("  ".repeat(depth) + line);
	}
}

/** What a test threw: its name and message (an assertion's says what differed), and where in the program's own code —
 *  never the debugger's frames, which an error thrown by a built-in carries. */
function errorText(error) {
	if (typeof error !== "object" || error === null || !("message" in error)) {
		return String(error);
	}

	const frames = String(error.stack ?? "").split("\n").filter((line) => /^\s+at /u.test(line) && line.includes("/workspace/"));

	return [`${error.name ?? "Error"}: ${error.message}`, ...frames.map((line) => line.trim())].join("\n");
}

/** A value as an assertion's message would show it, short. */
function shown(value) {
	let text;

	try {
		text = JSON.stringify(value) ?? String(value);
	} catch {
		text = String(value);
	}

	return text.length > 500 ? text.slice(0, 500) + "…" : text;
}

/** What a failed assertion compared (node:assert's AssertionError), as JSON for the debug worker; undefined otherwise. */
function assertionOf(error) {
	if (typeof error !== "object" || error === null || error.code !== "ERR_ASSERTION" || !("actual" in error)) {
		return undefined;
	}

	return JSON.stringify({ "actual": shown(error.actual), "expected": shown(error.expected), ...typeof error.operator === "string" ? { "operator": error.operator } : {} });
}

/** `work`, or node's failure once `timeout` ms pass without it settling (a test's `timeout` option); `work` as it is
 *  with none. */
async function within(work, timeout) {
	if (typeof timeout !== "number" || !Number.isFinite(timeout)) {
		return work;
	}

	let timer;

	try {
		return await Promise.race([work, new Promise((_resolve, reject) => {
			timer = real.setTimeout(() => {
				reject(Object.assign(new Error(`test timed out after ${timeout}ms`), { "code": "ERR_TEST_FAILURE", "failureType": "testTimeoutFailure" }));
			}, timeout);
		})]);
	} finally {
		real.clearTimeout(timer);
	}
}

async function runTest(node, titles, suite, depth) {
	const skip = node.options.skip;

	const began = performance.now();

	counts.tests += 1;
	report("test:start", titles);

	if (skip !== undefined && skip !== false) {
		counts.skipped += 1;
		ended(titles, "skip", began, "test", { "skip": skip });
		tell("end", JSON.stringify(titles), "skip");
		print(depth, `﹣ ${node.name} # SKIP${typeof skip === "string" ? " " + skip : ""}`);

		return;
	}

	await tell("start", JSON.stringify(titles));

	const retries = retriesOf(titles.join(" > "));
	let ran = await attempt(node, titles, suite, depth, 0);

	for (let retry = 1; retry <= retries && ran.error !== undefined && ran.skipped === undefined && ran.todoed === undefined; retry += 1) {
		print(depth, `↻ ${node.name}: it failed, so it's run again (${retry} of ${retries})`);

		for (const line of errorText(ran.error).split("\n")) {
			print(depth + 2, line);
		}

		ran = await attempt(node, titles, suite, depth, retry);
	}

	const { skipped, todoed, error } = ran;
	const outcome = skipped !== undefined ? "skip" : todoed !== undefined ? "todo" : error === undefined ? "pass" : "fail";

	counts[{ "pass": "pass", "fail": "fail", "skip": "skipped", "todo": "todo" }[outcome]] += 1;
	ended(titles, outcome, began, "test", { "skip": skipped, "todo": todoed, "error": error });
	tell("end", JSON.stringify(titles), outcome, error === undefined ? undefined : errorText(error), assertionOf(error));

	if (outcome === "pass") {
		print(depth, `✔ ${node.name}`);
	} else if (outcome === "fail") {
		print(depth, `✖ ${node.name}`);

		for (const line of errorText(error).split("\n")) {
			print(depth + 2, line);
		}
	} else {
		print(depth, `﹣ ${node.name} # ${outcome.toUpperCase()}${typeof (skipped ?? todoed) === "string" ? " " + (skipped ?? todoed) : ""}`);
	}
}

/** A test run once, its hooks with it: the `retry`th time over, and what came of it. */
async function attempt(node, titles, suite, depth, retry) {
	const todo = node.options.todo;
	const subtests = [];
	const afters = [];
	let skipped;
	let todoed = todo !== undefined && todo !== false ? todo : undefined;
	let error;
	const context = {
		"name": node.name,
		"fullName": titles.join(" > "),
		// (not node's: a test library's over this one)
		"retry": retry,
		"assert": assert,
		"diagnostic": (message) => print(depth + 1, `ℹ ${message}`),
		"skip": (message) => { skipped = message ?? true; },
		"todo": (message) => { todoed = message ?? true; },
		"after": (fn) => { afters.push(fn); },
		get "passed"() { return error === undefined; },
		"mock": mock,
		"test": (...args) => {
			const { name, options, fn } = parse(args[0], args[1], args[2]);
			const child = { "kind": "test", "name": String(name), "options": options, "fn": fn, "children": [], "hooks": hooks(), "parent": node };
			const running = runTest(child, [...titles, child.name], suite, depth + 1);

			subtests.push(running);

			return running;
		}
	};
	const suites = chain(suite);

	// (its hooks, itself and its subtests, within its `timeout`, as node times them; what's to run after it does so whether
	// or not it failed)
	for (const part of [async () => {
		for (const each of suites) {
			for (const fn of each.hooks.beforeEach) {
				await call(fn, context);
			}
		}

		await call(node.fn, context);
		await Promise.all(subtests);
	}, async () => {
		for (const each of suites.toReversed()) {
			for (const fn of each.hooks.afterEach) {
				await call(fn, context);
			}
		}
	}]) {
		try {
			await within(part(), node.options.timeout);
		} catch (thrown) {
			error ??= thrown;
		}
	}

	for (const fn of afters) {
		try {
			await fn(context);
		} catch (thrown) {
			error ??= thrown;
		}
	}

	return { "skipped": skipped, "todoed": todoed, "error": error };
}

async function runSuite(suite, titles, depth) {
	const skip = suite.options?.skip ?? suite.options?.todo;

	const began = performance.now();
	const failed = counts.fail;

	if (suite !== root) {
		print(depth, `▶ ${suite.name}`);
		report("test:start", titles);
	}

	if (skip !== undefined && skip !== false) {
		const outcome = suite.options.skip === undefined
			? "todo"
			: "skip";

		ended(titles, outcome, began, "suite", { [outcome]: skip });

		return;
	}

	try {
		for (const fn of suite.hooks.before) {
			await call(fn, {});
		}

		for (const child of suite.children) {
			const childTitles = [...titles, child.name];

			if (child.kind === "suite") {
				await runSuite(child, childTitles, depth + 1);
			} else {
				await runTest(child, childTitles, suite, suite === root ? depth : depth + 1);
			}
		}

		for (const fn of suite.hooks.after) {
			await call(fn, {});
		}
	} catch (error) {
		// (a describe's hook fails it, and what's after it runs; the file's ends the file)
		if (suite === root) {
			throw error;
		}

		counts.fail += 1;
		print(depth, `✖ ${suite.name}: a hook failed`);

		for (const line of errorText(error).split("\n")) {
			print(depth + 2, line);
		}
	}

	if (suite !== root) {
		const outcome = counts.fail > failed
			? "fail"
			: "pass";

		ended(titles, outcome, began, "suite");
	}
}

/** What of `suite` is marked `only`: its own that are, or all of one that is with none in it marked. */
function onlyIn(suite) {
	const marked = suite.children.filter((child) => onlyIn(child) || child.options.only === true);

	if (marked.length > 0 || suite === root) {
		suite.children = marked;
	}

	return marked.length > 0;
}

async function runAll() {
	reporters = await reportersOf();

	if (onlyOnly) {
		onlyIn(root);
	}

	try {
		await runSuite(root, [], 0);
	} catch (error) {
		counts.fail += 1;
		console.log("✖ a hook failed");
		console.log(errorText(error));
	}

	print(0, `ℹ tests ${counts.tests}`);
	print(0, `ℹ pass ${counts.pass}`);
	print(0, `ℹ fail ${counts.fail}`);
	print(0, `ℹ skipped ${counts.skipped}`);
	print(0, `ℹ todo ${counts.todo}`);

	for (const each of reporters) {
		each.end();
	}

	await Promise.all(reporters.map((each) => each.drained));

	// (what failed, a hook too, fails the process, as node's does)
	if (counts.fail > 0) {
		process.exitCode = 1;
	}

	tell("done", String(counts.fail));
}

const before = hook("before");
const after = hook("after");
const beforeEach = hook("beforeEach");
const afterEach = hook("afterEach");

// (node's default export is `test`, with the rest on it too)
Object.assign(test, {
	"onlyOnly": () => { onlyOnly = true; },
	"retrying": (of) => { retriesOf = of; },
	"mock": mock,
	"test": test,
	"it": test,
	"describe": describe,
	"suite": describe,
	"before": before,
	"after": after,
	"beforeEach": beforeEach,
	"afterEach": afterEach
});

export default test;
export { after, afterEach, before, beforeEach, describe, test as it, mock, describe as suite, test };
