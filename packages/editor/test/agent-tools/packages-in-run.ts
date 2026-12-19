/**
 * A package a run imports, loaded in the run at the version package.json's range pins (workbench/versions.ts,
 * run/install.ts): nothing installed.
 *
 *   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/packages-in-run.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { sharedSession } from "../architecture-harness";

const session = sharedSession("packages-in-run");
const { runTests } = session;

test("a package the program imports loads in the run", async () => {
	// (a new workspace has no package.json: one that names it, and its version pinned as one's written)
	await session.request("files.write", { "path": "package.json","content": JSON.stringify({
			"name": "packages-in-run",
			"dependencies": { "react": "^19" }
		}, null, 2) + "\n" }, 30_000);
	await session.eventually("react's version pinned", async () => ((await session.request("files.read", { "path": ".silo/local/versions.json" }, 30_000).catch(() => ({ "content": "" }))).content.includes("\"react\"")
		? true
		: undefined), 120_000);
	await session.request("files.write", { "path": "debugger-package.test.mjs", "content": `import assert from "node:assert";
import { test } from "node:test";
import React from "react";

test("react", () => { assert.equal(typeof React.createElement, "function"); });
` }, 30_000);

	const answer = await runTests(["debugger-package.test.mjs"]);

	assert.deepEqual(answer.files.map((file) => [
		file.file,
		file.exit,
		file.tests.map((each) => each.outcome)
	]), [
		[
			"debugger-package.test.mjs",
			0,
			["pass"]
		]
	], JSON.stringify(answer).slice(0, 1500));
});
