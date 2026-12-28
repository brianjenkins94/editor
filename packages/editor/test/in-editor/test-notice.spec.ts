// What a file's tests notice broken (packages/editor/workbench/tests-needed/test-notice.ts): Tests: What This File's Tests Notice
// Broken, what it says, and its drop candidate in Problems, on the test's line. And Tests: Check Tests That Never Failed,
// which picks from the runs kept, and doesn't doubt again what a check settled. Runs in the editor: Run File.
import { expect, test } from "@playwright/test";

import { openEditor, openFile, problems, runCommand } from "./editor";

test("a test that notices nothing left out is a drop candidate in Problems", async ({ page }) => {
	const workbench = await openEditor(page, {
		"add.mjs": "export function add(one, other) {\n\treturn one + other;\n}\n",
		"add.test.mjs": "import assert from \"node:assert\";\nimport { test } from \"node:test\";\nimport { add } from \"./add.mjs\";\n\ntest(\"adds\", () => { assert.equal(add(1, 2), 3); });\ntest(\"asserts nothing\", () => { add(1, 2); });\n"
	});

	await openFile(workbench, "add.test.mjs");
	await runCommand(workbench, "Tests: What This File's Tests Notice Broken");
	await expect(workbench.locator(".notification-toast").getByText("1 of 2 tests noticed code left out. 1 noticed nothing: in Problems, for you to decide.")).toBeVisible({ "timeout": 120_000 });

	const rows = await problems(workbench);

	await expect(rows.filter({ "hasText": "This test noticed none of the 1 statements it runs left out" })).toContainText("Ln 6");

	// (settled: only the one that noticed nothing is left, for a person)
	await runCommand(workbench, "Tests: Check Tests That Never Failed");
	await expect(workbench.locator(".quick-input-list .monaco-list-row")).toHaveCount(1);
	await expect(workbench.locator(".quick-input-list .monaco-list-row")).toContainText("add.test.mjs#asserts nothing");
});

test("a test that never failed is picked from the runs kept, and checked", async ({ page }) => {
	const workbench = await openEditor(page, {
		"add.mjs": "export function add(one, other) {\n\treturn one + other;\n}\n",
		"add.test.mjs": "import assert from \"node:assert\";\nimport { test } from \"node:test\";\nimport { add } from \"./add.mjs\";\n\ntest(\"adds\", () => { assert.equal(add(1, 2), 3); });\n",
		".silo/runs/local.jsonl": JSON.stringify({
			"type": "run",
			"version": 1,
			"id": "one",
			"title": "Run File add.test.mjs",
			"entry": "add.test.mjs",
			"cwd": "",
			"startedAt": "2026-12-01T00:00:00.000Z",
			"endedAt": "2026-12-01T00:00:01.000Z",
			"exit": 0,
			"user": "local",
			"environment": {
				"runtime": "tsval",
				"engine": "chromium-150",
				"os": "windows",
				"cores": 8,
				"name": "default"
			},
			"files": { "add.mjs": "a1", "add.test.mjs": "t1" },
			"tests": [
				{ "id": "add.test.mjs#adds", "outcome": "pass" }
			]
		}) + "\n"
	});

	await runCommand(workbench, "Tests: Check Tests That Never Failed");
	await expect(workbench.locator(".quick-input-list .monaco-list-row")).toContainText("1 never failed, in up to 1 runs over 1 versions of their code");
	await workbench.locator(".quick-input-widget input[type='text']").first().press("Enter");
	await expect(workbench.locator(".notification-toast").getByText("1 of 1 tests noticed code left out.")).toBeVisible({ "timeout": 120_000 });
});
