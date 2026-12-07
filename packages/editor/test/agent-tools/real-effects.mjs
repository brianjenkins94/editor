/**
 * A run's real effects, decided per call by the policy (run/worker.ts): a write the policy doesn't decide
 * stops the run and asks, in the Margin on its line, and the files after it wait.
 *
 *   node --test --test-global-setup=test/architecture-harness.mjs test/agent-tools/real-effects.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { sharedSession } from "../architecture-harness.mjs";

const session = sharedSession("real-effects");
const { ask, runTests } = session;

test("a write the policy doesn't decide stops the run and asks, in the Margin on its line; the files after it wait", async () => {
	await session.request("files.write", { "path": "debugger-writes.test.mjs", "content": `import assert from "node:assert";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";

test("writes", () => {
	writeFileSync("/workspace/debugger-wrote.txt", "written");
	assert.equal(readFileSync("/workspace/debugger-wrote.txt", "utf8"), "written");
});
` }, 30_000);
	await session.request("files.write", { "path": "debugger-after.test.mjs", "content": "import { test } from \"node:test\";\n\ntest(\"after\", () => {});\n" }, 30_000);

	const asked = await runTests(["debugger-writes.test.mjs", "debugger-after.test.mjs"]);
	const [writes] = asked.files;

	assert.deepEqual([
		writes.file,
		writes.asking?.capability,
		writes.asking?.resource,
		writes.asking?.line
	], [
		"debugger-writes.test.mjs",
		"fs:write",
		"/workspace/debugger-wrote.txt",
		6
	], JSON.stringify(asked).slice(0, 1500));
	assert.deepEqual(asked.left, ["debugger-after.test.mjs"], "the file after it isn't run yet");
	await assert.rejects(ask("files.read", { "path": "debugger-wrote.txt" }), /doesn't exist/u, "nothing written while it asks");

	// (the run waits for its answer, listed as running; stopped here, as Cancel stops it)
	const waiting = (await ask("runs.list", {})).find((run) => run.title === "Run File debugger-writes.test.mjs" && run.state === "running");

	assert.ok(waiting !== undefined, "its run waits for the answer");
	assert.equal(await ask("runs.stop", { "id": waiting.id }), true);
});
