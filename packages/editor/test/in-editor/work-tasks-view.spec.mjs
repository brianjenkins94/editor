/**
 * Tasks (workbench/work-tasks-view.tsx), as a person has them: the tasks under .silo/tasks/, each in its state, done once
 * the tests its criteria name pass, which its button runs; a claim set from there; a new one made from there. Runs in the
 * editor: test/in-editor.mjs.
 */
import { expect, test } from "@playwright/test";

import { openEditor, runCommand } from "./editor.mjs";

const json = (value) => JSON.stringify(value, null, 2) + "\n";
const files = {
	".silo/features.json": json({
		"Adding": {
			"status": "active",
			"why": "Adds.",
			"since": "2026-11-29",
			"what": "Adds.",
			"paths": ["math.mjs"],
			"tests": ["add.test.mjs"]
		}
	}),
	".silo/tasks/add-twice.json": json({
		"title": "Add twice",
		"feature": "Adding",
		"criteria": [
			{
				"says": "one and one make two",
				"tests": ["add.test.mjs#adds"]
			}
		]
	}),
	".silo/tasks/after-adding.json": json({
		"title": "After adding",
		"blockedBy": ["add-twice"]
	}),
	"math.mjs": "export function add(one, other) {\n\treturn one + other;\n}\n",
	"add.test.mjs": "import assert from \"node:assert/strict\";\nimport { test } from \"node:test\";\n\nimport { add } from \"./math.mjs\";\n\ntest(\"adds\", () => {\n\tassert.equal(add(1, 1), 2);\n});\n"
};

test("each task in its state, done when its criteria's tests pass, a claim set and a task made from the view", async ({ page }) => {
	const workbench = await openEditor(page, files);
	const task = (id) => workbench.locator(`[data-task='${id}']`).first();
	const state = (id) => task(id).locator("wa-badge").first();

	await runCommand(workbench, "Silo: Show Tasks");

	await expect(state("add-twice")).toHaveText("ready", { "timeout": 30_000 });
	await expect(state("after-adding")).toHaveText("blocked");
	await expect(task("after-adding")).toContainText("Waits on add-twice");
	await expect(task("add-twice")).toContainText("adds: not run");
	await expect(workbench.locator(".wt")).toContainText("Tasks: 1 ready, 1 blocked.");

	// Its tests, run from there: passing, it's done, and what waited on it is ready.
	await task("add-twice").locator("wa-button[aria-label=\"Run add-twice's tests\"]").click();
	await expect(state("add-twice")).toHaveText("done", { "timeout": 90_000 });
	await expect(task("add-twice")).toContainText("adds: pass");
	await expect(state("after-adding")).toHaveText("ready");

	// A claim: held, from its menu.
	await task("after-adding").locator("wa-button[aria-label='Claim after-adding']").click();
	await task("after-adding").locator("wa-dropdown-item", { "hasText": /^held$/u }).click();
	await expect(state("after-adding")).toHaveText("held", { "timeout": 30_000 });

	// A new one: its title, the feature it serves, and its file opened.
	await workbench.locator(".wt wa-button", { "hasText": "New Task…" }).click();

	const input = workbench.locator(".quick-input-widget input").first();

	await input.fill("Subtract too");
	await input.press("Enter");
	await expect(workbench.locator(".quick-input-list .monaco-list-row", { "hasText": "Adding" }).first()).toBeVisible({ "timeout": 15_000 });
	await input.fill("Adding");
	await input.press("Enter");
	await expect(workbench.locator(".tab.active", { "hasText": "subtract-too.json" })).toBeVisible({ "timeout": 30_000 });
	await expect(state("subtract-too")).toHaveText("ready", { "timeout": 30_000 });
	await expect(task("subtract-too")).toContainText("Adding");
});
