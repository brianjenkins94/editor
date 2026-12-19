/**
 * Test files run as runs_tests runs them (`tests.run`): a run stopped from outside, and the tests a change takes, as
 * runs_affected picks them.
 *
 *   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/runs-tests.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { sharedSession } from "../architecture-harness";

const session = sharedSession("runs-tests");
const { ask, runTests } = session;

test("a run of test files stopped from outside (runs_stop) stops whole, as Ctrl+C stops node --test: the files after it not run", async () => {
	await session.request("files.write", { "path": "stop-hangs.test.mjs", "content": "import { test } from \"node:test\";\n\ntest(\"hangs\", () => new Promise(() => { (function again() { setTimeout(again, 1000); })(); }));\n" }, 30_000);
	await session.request("files.write", { "path": "stop-after.test.mjs", "content": "import { test } from \"node:test\";\n\ntest(\"after\", () => {});\n" }, 30_000);

	const started = runTests(["stop-hangs.test.mjs", "stop-after.test.mjs"]);

	// (its file's run, as runs_list has it, stopped as runs_stop stops it)
	let hanging;

	for (let tries = 0; hanging === undefined && tries < 60; tries++) {
		hanging = (await ask("runs.list", {})).find((run) => run.title === "Run File stop-hangs.test.mjs" && run.state === "running");

		if (hanging === undefined) {
			await new Promise((resolve) => { setTimeout(resolve, 500); });
		}
	}

	assert.ok(hanging !== undefined, "its file's run is listed");
	await ask("runs.stop", { "id": hanging.id });

	const answer = await started;

	assert.deepEqual(answer.files.map((each) => each.file), ["stop-hangs.test.mjs"], `the file after it isn't run: ${JSON.stringify(answer).slice(0, 1500)}`);

	// (and it's kept under the id it was listed under: one run, one id, F-40)
	await session.eventually("the run kept under its listed id", async () => {
		const found = await ask("files.grep", { "pattern": hanging.id, "glob": ".silo/local/raw" });

		return JSON.stringify(found).includes(hanging.id)
			? found
			: undefined;
	}, 60_000);
});

test("a change to code no test here ran takes the tests of what imports it (runs_affected's by)", async () => {
	await session.request("files.write", { "path": "affected-by/later.mjs", "content": "export const later = 1;\n" }, 30_000);
	await session.request("files.write", { "path": "affected-by/first.test.mjs", "content": `import assert from "node:assert";
import { test } from "node:test";

test("never loads its neighbour", async () => {
	if (Date.now() < 0) {
		await import("./later.mjs");
	}

	assert.ok(true);
});
` }, 30_000);

	const answer = await runTests(["affected-by/first.test.mjs"]);

	assert.deepEqual(answer.files[0].tests.map((each) => each.outcome), ["pass"], JSON.stringify(answer).slice(0, 2000));

	// (the change since the last commit: both files are new)
	const affected = await session.eventually("the run's trace", async () => {
		const found = await ask("tests.affected");

		return found.why.find((each) => each.path === "affected-by/later.mjs")?.tests > 0
			? found
			: undefined;
	}, 60_000);
	const later = affected.why.find((each) => each.path === "affected-by/later.mjs");

	assert.deepEqual([later.why, later.by], ["not run", "importers"]);
	assert.deepEqual(affected.tests.filter(({ file }) => file.startsWith("affected-by/")).map(({ id }) => id), ["affected-by/first.test.mjs#never loads its neighbour"]);
	await ask("files.delete", { "path": "affected-by" });
});
