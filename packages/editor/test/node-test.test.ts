// The editor's node:test (packages/almostnode/node-test.ts), run here by Node as the debugger runs it: a test's `timeout`
// fails it as node's does once it hasn't settled in time, and one that settles within it passes; and its `mock` holds
// where node's does, the same tests passing under both; its reporters are given the events node's are; and a failed hook
// fails the process as node's does.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { test } from "node:test";
import * as fs from "@brianjenkins94/util/fs";

// What `body` (tests declared with `test` from the editor's node:test, or with `node`, Node's own, or with `playwright`, the
// editor's @playwright/test over its node:test, with a page that's nothing) prints when Node runs it, given `flags` and,
// beside it, `files`, and the status it exits with.
async function ran(body, { node = false, playwright = false, flags = [], files = {}, env = {} }: { "node"?: boolean; "playwright"?: boolean; "env"?: Record<string, string>; "flags"?: string[]; "files"?: Record<string, string> } = {}) {
	const folder = await fs.mkdtemp(path.join(fs.tmpdir(), "node-test-"));

	try {
		// (the TypeScript as the run's worker hands it over, which Node runs by stripping its types; the page's host is set by a
		// module of its own, imported first, as imports run before the code around them)
		await fs.copyFile(new URL("../../almostnode/node-test.ts", import.meta.url), path.join(folder, "node-test.ts"));
		await fs.writeFile(path.join(folder, "playwright-test.ts"), fs.readFileSync(new URL("../../playwright/src/playwright-test.ts", import.meta.url)).replace("from \"node:test\"", "from \"./node-test.ts\""));
		await fs.writeFile(path.join(folder, "host.mjs"), "globalThis.__editorPlaywright = { \"page\": () => ({}), \"release\": async () => {} };\n");
		await fs.writeFile(path.join(folder, "tests.mjs"), playwright
			? `import "./host.mjs";\nimport { test } from "./playwright-test.ts";\n${body}\n`
			: `import test from ${JSON.stringify(node ? "node:test" : "./node-test.ts")};\n${body}\n`);

		for (const [name, text] of Object.entries(files)) {
			await fs.writeFile(path.join(folder, name), text);
		}

		const { stdout, status } = spawnSync(process.execPath, [
			...flags,
			path.join(folder, "tests.mjs")
		], {
			"cwd": folder,
			"encoding": "utf8",
			"env": { ...process.env, ...env, "NODE_TEST_CONTEXT": undefined }
		});

		return { "printed": stdout, "status": status };
	} finally {
		await fs.rm(folder, { "recursive": true, "force": true });
	}
}

test("a test's timeout fails it as node's does when it hasn't settled in time; one that settles in time passes", async () => {
	const { printed } = await ran([
		"test(\"never settles\", { timeout: 30 }, () => new Promise(() => {}));",
		"test(\"settles in time\", { timeout: 1000 }, () => new Promise((resolve) => { setTimeout(resolve, 10); }));",
		"test(\"no timeout\", () => {});"
	].join("\n"));

	assert.match(printed, /✖ never settles\n\s+(?:\S.*)?test timed out after 30ms/u, printed);
	assert.match(printed, /✔ settles in time/u, printed);
	assert.match(printed, /✔ no timeout/u, printed);
	assert.match(printed, /ℹ pass 2\nℹ fail 1/u, printed);
});

test("@playwright/test's setTimeout fails a test that hasn't settled in time, set in it or before it, three times as long if it's slow; a test with none waits", async () => {
	const { printed } = await ran([
		"test(\"never settles\", async () => { test.setTimeout(30); await new Promise(() => {}); });",
		"test(\"settles\", async () => { await new Promise((resolve) => { setTimeout(resolve, 60); }); });",
		"test(\"is slow\", async () => { test.setTimeout(400); test.slow(); await new Promise((resolve) => { setTimeout(resolve, 600); }); });",
		"test.setTimeout(40);",
		"test(\"after a timeout set\", async () => { await new Promise(() => {}); });"
	].join("\n"), { "playwright": true });

	assert.match(printed, /✖ never settles\n\s+(?:\S.*)?Test timeout of 30ms exceeded\./u, printed);
	assert.match(printed, /✔ settles/u, printed);
	assert.match(printed, /✔ is slow/u, printed);
	assert.match(printed, /✖ after a timeout set\n\s+(?:\S.*)?Test timeout of 40ms exceeded\./u, printed);
});

test("a hook that fails fails the process, as node's does, though no test ran", async () => {
	const body = [
		"test.before(() => { throw new Error(\"no Chromium to launch\"); });",
		"test(\"needs it\", () => {});"
	].join("\n");
	const statuses = [];

	for (const node of [true, false]) {
		statuses.push((await ran(body, { "node": node })).status);
	}

	assert.deepEqual(statuses, [1, 1]);
});

// Tests of `mock` that hold under node's own, so under the editor's they say it does as node's does.
const MOCKED = String.raw`
import assert from "node:assert/strict";
const { mock } = test;

test("timers: due ones run on a tick, in the order they're due; one set as another runs is due from the tick's end; cleared ones don't", () => {
	mock.timers.enable({ "apis": ["setTimeout", "setInterval"] });

	try {
		const ran = [];

		setTimeout(() => { ran.push("b"); }, 20);
		setTimeout(() => { ran.push("a"); setTimeout(() => { ran.push("a2"); }, 5); }, 10);
		clearTimeout(setTimeout(() => { ran.push("never"); }, 15));
		mock.timers.tick(9);
		assert.deepEqual(ran, []);
		mock.timers.tick(11);
		assert.deepEqual(ran, ["a", "b"]);
		mock.timers.tick(5);
		assert.deepEqual(ran, ["a", "b", "a2"]);

		// (one of no delay set as another runs: due now, so in the same tick)
		const now = [];

		setTimeout(() => { now.push("z"); setTimeout(() => { now.push("z2"); }, 0); }, 0);
		mock.timers.tick(0);
		assert.deepEqual(now, ["z", "z2"]);

		const every = [];
		const interval = setInterval((what) => { every.push(what); }, 10, "x");

		mock.timers.tick(35);
		clearInterval(interval);
		mock.timers.tick(100);
		assert.deepEqual(every, ["x", "x", "x"]);
	} finally {
		mock.timers.reset();
	}
});

test("timers: Date and setImmediate on the mocked clock, and runAll; reset gives the real ones back", () => {
	const realSetTimeout = setTimeout;

	mock.timers.enable({ "apis": ["setTimeout", "setImmediate", "Date"], "now": 1000 });

	try {
		assert.equal(Date.now(), 1000);
		assert.equal(new Date().getTime(), 1000);
		assert.equal(new Date(5).getTime(), 5);

		const ran = [];

		setImmediate(() => { ran.push("immediate"); });
		setTimeout(() => { ran.push("later"); }, 500);
		mock.timers.runAll();
		assert.deepEqual(ran, ["immediate", "later"]);
		assert.equal(Date.now(), 1500);
	} finally {
		mock.timers.reset();
	}

	assert.equal(setTimeout, realSetTimeout);
	assert.notEqual(Date.now(), 1500);
});

test("fn: its calls kept, with their arguments, results and this; an implementation, once and for good", () => {
	const add = mock.fn((one, other) => one + other);

	assert.equal(add(1, 2), 3);
	add.mock.mockImplementationOnce(() => "once");
	assert.equal(add(1, 2), "once");
	assert.equal(add(2, 2), 4);
	assert.equal(add.mock.callCount(), 3);
	assert.deepEqual(add.mock.calls.map((call) => [call.arguments, call.result]), [[[1, 2], 3], [[1, 2], "once"], [[2, 2], 4]]);
	add.mock.resetCalls();
	assert.equal(add.mock.callCount(), 0);
});

test("method: an object's method mocked, its calls kept, and restored", () => {
	const object = { "greet": (who) => "hello, " + who };
	const greet = mock.method(object, "greet", (who) => "hi, " + who);

	assert.equal(object.greet("ada"), "hi, ada");
	assert.equal(greet.mock.calls[0].arguments[0], "ada");
	greet.mock.restore();
	assert.equal(object.greet("ada"), "hello, ada");
});
`;

test("mock: fn, method and timers do as node's do — the same tests pass under both", async () => {
	for (const node of [true, false]) {
		const { printed } = await ran(MOCKED, { "node": node });

		assert.match(printed, /ℹ pass 4\nℹ fail 0/u, `${node ? "node's" : "the editor's"}: ${printed}`);
	}
});

// A module reporter, as silo's reporter.ts is: what it writes of the events it's given.
const REPORTER = String.raw`
export default async function* (source) {
	for await (const { type, data } of source) {
		if (type === "test:start" || type === "test:pass" || type === "test:fail") {
			yield JSON.stringify([type, data.name, data.nesting, data.details?.type ?? null, data.skip ?? data.todo ?? null, typeof data.details?.duration_ms]) + "\n";
		}
	}
}
`;

test("reporters: a module --test-reporter names is given the events node's gives it, suites, subtests, skips and todos too", async () => {
	const body = String.raw`
import assert from "node:assert";

test.describe("Sum", () => {
	test("adds", () => { assert.equal(1 + 1, 2); });
	test("subtracts", () => { assert.equal(1 - 1, 1); });
	test.describe("inner", () => {
		test("deep", () => {});
	});
});
test("outer", async (t) => {
	await t.test("sub", () => {});
});
test.skip("later", () => {});
test.todo("someday", () => {});
`;
	const options = {
		"flags": [
			"--test-reporter=./reporter.mjs",
			"--test-reporter-destination=stdout"
		],
		"files": { "reporter.mjs": REPORTER }
	};
	const nodes = (await ran(body, { ...options, "node": true })).printed;
	const editors = (await ran(body, options)).printed;

	assert.equal(editors, nodes);
	assert.match(editors, /\["test:fail","Sum",0,"suite",null,"number"\]/u);
});

test("@playwright/test runs what npx playwright test asked for: the tests whose describes and title match, in the time given", async () => {
	const body = "test.describe(\"home\", () => {\n\ttest(\"greets\", () => {});\n\ttest(\"never settles\", () => new Promise(() => {}));\n});\ntest(\"greets elsewhere\", () => {});";
	const { printed } = await ran(body, { "playwright": true, "env": { "EDITOR_PLAYWRIGHT": JSON.stringify({ "grep": "home", "timeout": 30 }) } });

	assert.match(printed, /✔ greets/u, printed);
	assert.match(printed, /✖ never settles[^]*Test timeout of 30ms exceeded\./u, printed);
	assert.doesNotMatch(printed, /elsewhere/u, printed);
});
