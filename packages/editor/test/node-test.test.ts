// The editor's node:test (packages/almostnode/node-test.ts), run here by Node as the debugger runs it: a test's `timeout`
// fails it as node's does once it hasn't settled in time, and one that settles within it passes; and its `mock` holds
// where node's does, the same tests passing under both; its reporters are given the events node's are; and a failed hook
// fails the process as node's does.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { test } from "node:test";
import * as url from "node:url";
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
		await fs.writeFile(path.join(folder, "host.mjs"), "globalThis.__editorPlaywright = { \"page\": () => ({}), \"release\": async () => {}, \"devices\": { \"iPhone 13\": { \"viewport\": { \"width\": 390 } } } };\n");
		await fs.writeFile(path.join(folder, "tests.mjs"), playwright
			? `import "./host.mjs";\nimport { devices, test } from "./playwright-test.ts";\n${body}\n`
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

// Specs whose tests end as they do under Playwright's own runner: what a describe gives its tests, wherever in it that's
// written, and which of them run.
const SPECS = {
	"scopes": `
const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const same = (one, other) => { if (one !== other) { throw new Error(one + " isn't " + other); } };

test("in its file's time", async () => { await wait(200); });
test.setTimeout(60);
test("never settles", async () => { await new Promise(() => {}); });
test("sets its own", async () => { test.setTimeout(500); await wait(100); });
test("is slow", async () => { test.setTimeout(200); test.slow(); await wait(300); });
test.describe("longer", () => { test("settles", async () => { await wait(100); }); test.describe.configure({ "timeout": 1000 }); });
test.describe("dark", () => {
	test("uses", ({ colorScheme, baseURL }) => { same([colorScheme, baseURL].join(" "), "dark http://a/"); });
	test.use({ "colorScheme": "dark" });
	test.describe("in it", () => { test.use({ "baseURL": "http://b/" }); test("uses both", ({ colorScheme, baseURL }) => { same([colorScheme, baseURL].join(" "), "dark http://b/"); }); });
	test("isn't its describe's", ({ baseURL }) => { same(baseURL, "http://a/"); });
});
test("isn't dark", ({ colorScheme }) => { same(colorScheme, "light"); });
test.describe.serial("one after another", () => {
	let hooks = 0;
	test.beforeEach(() => { hooks += 1; });
	test("first", () => {});
	test("second", () => { throw new Error("it fails"); });
	test("third", () => {});
	test.afterAll(() => { same(hooks, 2); });
});
test.describe("each on its own", () => { test("fails", () => { throw new Error("it fails"); }); test("runs all the same", () => {}); });
test.describe("skipped", { "tag": "@later" }, () => { test("not run", () => { throw new Error("it ran"); }); test.skip(({ browserName }) => browserName === "chromium", "not in this one"); });
test.describe(() => { let ready = false; test.beforeEach(() => { ready = true; }); test("in a describe with no name", () => { same(ready, true); }); });
test("a phone's", () => { same(devices["iPhone 13"].viewport.width, 390); });
`,
	"only": `
test("not one of them", () => { throw new Error("it ran"); });
test.only("one", () => {});
test.describe("some", () => { test("not this", () => { throw new Error("it ran"); }); test.only("this", () => {}); });
test.describe.only("all of these", () => { test("a", () => {}); test("b", () => {}); });
`
};

// Each test's title, last of its describes', and how it ended, by Playwright's own runner.
async function ranByPlaywright(body: string): Promise<string[]> {
	// (in this package, for it to find playwright)
	const folder = await fs.mkdtemp(new URL("../node_modules/.playwright-", import.meta.url).pathname.replace(/^\/(?=[A-Z]:)/u, ""));

	try {
		await fs.writeFile(path.join(folder, "one.spec.mjs"), `import { devices, test } from "playwright/test";\n${body}`);
		await fs.writeFile(path.join(folder, "playwright.config.mjs"), "export default { \"testDir\": \".\", \"outputDir\": \"out\", \"workers\": 1, \"reporter\": \"json\", \"use\": { \"baseURL\": \"http://a/\" } };\n");

		const cli = new URL("../node_modules/playwright/cli.js", import.meta.url);
		const { stdout } = spawnSync(process.execPath, [url.fileURLToPath(cli), "test", "-c", folder], { "cwd": folder, "encoding": "utf8", "env": { ...process.env, "CI": undefined, "NODE_TEST_CONTEXT": undefined, "NODE_OPTIONS": undefined } });
		const titled = ({ specs = [], suites = [] }) => [...specs.map(({ title, tests }) => `${{ "expected": "✔", "unexpected": "✖", "skipped": "﹣" }[tests[0].status]} ${title}`), ...suites.flatMap(titled)];

		return titled(JSON.parse(stdout));
	} finally {
		await fs.rm(folder, { "recursive": true, "force": true });
	}
}

const byName = (one: string, other: string): number => one.localeCompare(other);

for (const [name, body] of Object.entries(SPECS)) {
	test(`@playwright/test runs what Playwright's own runner does, and each test ends as it does there: ${name}`, async () => {
		const [{ printed }, theirs] = await Promise.all([
			ran(body, { "playwright": true, "env": { "EDITOR_PLAYWRIGHT": JSON.stringify({ "use": { "baseURL": "http://a/" } }) } }),
			ranByPlaywright(body)
		]);
		const ours = printed.split("\n").flatMap((line) => /^\s*(?<ended>[✔✖﹣] .*?)(?: # SKIP.*)?$/u.exec(line)?.groups["ended"] ?? []);

		assert.ok(theirs.length > 3, theirs.join("\n"));
		assert.deepEqual(ours.toSorted(byName), theirs.toSorted(byName), printed);
	});
}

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
