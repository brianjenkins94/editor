/**
 * A run's real effects, decided per call by the policy (run/worker.ts): a write the policy doesn't decide
 * stops the run and asks, in the Margin on its line, and the files after it wait.
 *
 *   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/real-effects.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { sharedSession } from "../architecture-harness";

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

test("a line in the terminal whose program asks says what it asks, rather than waiting on it", async () => {
	await session.request("files.write", { "path": "terminal-writes.mjs", "content": "import { writeFileSync } from \"node:fs\";\n\nwriteFileSync(\"/workspace/terminal-wrote.txt\", \"written\");\n" }, 30_000);

	const ran = await session.request("terminal.run", { "line": "node terminal-writes.mjs" }, 120_000);

	assert.deepEqual([ran.asking?.capability, ran.asking?.resource, ran.asking?.line], ["fs:write", "/workspace/terminal-wrote.txt", 3], JSON.stringify(ran).slice(0, 1500));

	const waiting = (await ask("runs.list", {})).find((run) => run.title === "node terminal-writes.mjs" && run.state === "running");

	assert.ok(waiting !== undefined, "its run waits for the answer");
	assert.equal(await ask("runs.stop", { "id": waiting.id }), true);
});

test("a write through fs reached another way, process.getBuiltinModule or a require of the program's own, asks too", async () => {
	const ways = {
		"builtin-writes.test.mjs": "const { writeFileSync } = process.getBuiltinModule(\"node:fs\");",
		"required-writes.test.mjs": "import { createRequire } from \"node:module\";\n\nconst { writeFileSync } = createRequire(import.meta.url)(\"fs\");"
	};

	for (const [file, reached] of Object.entries(ways)) {
		const wrote = `/workspace/${file}.txt`;

		await session.request("files.write", { "path": file, "content": `import { test } from "node:test";\n${reached}\n\ntest("writes", () => {\n\twriteFileSync(${JSON.stringify(wrote)}, "written");\n});\n` }, 30_000);

		const asked = await runTests([file]);
		const [writes] = asked.files;

		assert.deepEqual([writes.asking?.capability, writes.asking?.resource], ["fs:write", wrote], JSON.stringify(asked).slice(0, 1500));
		await assert.rejects(ask("files.read", { "path": `${file}.txt` }), /doesn't exist/u, "nothing written while it asks");

		const waiting = (await ask("runs.list", {})).find((run) => run.title === `Run File ${file}` && run.state === "running");

		assert.equal(await ask("runs.stop", { "id": waiting.id }), true);
	}
});
