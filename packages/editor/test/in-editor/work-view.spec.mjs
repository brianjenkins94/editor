/**
 * Work (workbench/work-view.tsx), as a person has it: what's to do by feature, derived from the ledger and the runs: a
 * planned feature under way, built once its tests run green there; a feature's failing test once it fails; a parked one
 * listed with why. Runs in the editor: test/in-editor.mjs.
 */
import { expect, test } from "@playwright/test";

import { ledger, openEditor, runCommand } from "./editor.mjs";

const unit = (imports, body) => `import assert from "node:assert/strict";\nimport { test } from "node:test";\n\n${imports}\n\n${body}\n`;
const files = {
	...ledger({
		"Adding": {
			"status": "active",
			"why": "w",
			"since": "2026-11-29",
			"what": "Adds.",
			"paths": ["math.mjs"],
			"tests": ["add.test.mjs"]
		},
		"Subtracting": {
			"status": "planned",
			"why": "next",
			"since": "2026-11-29",
			"what": "Subtracts.",
			"paths": ["subtract.mjs"],
			"tests": ["subtract.test.mjs"]
		},
		"Dividing": {
			"status": "planned",
			"why": "later",
			"since": "2026-11-29",
			"what": "Divides.",
			"tests": ["divide.test.mjs"]
		},
		"Graphing": {
			"status": "parked",
			"why": "after the math",
			"open": ["Bars or lines?"],
			"since": "2026-11-29",
			"what": "Graphs."
		}
	}),
	"math.mjs": "export function add(one, other) {\n\treturn one + other + 1;\n}\n",
	"subtract.mjs": "export function subtract(one, other) {\n\treturn one - other;\n}\n",
	"add.test.mjs": unit("import { add } from \"./math.mjs\";", "test(\"adds\", () => {\n\tassert.equal(add(1, 1), 2);\n});"),
	"subtract.test.mjs": unit("import { subtract } from \"./subtract.mjs\";", "test(\"subtracts\", () => {\n\tassert.equal(subtract(3, 1), 2);\n});")
};

test("what's to do by feature: a planned one under way, then built once its tests pass; a failing test; a parked one", async ({ page }) => {
	const workbench = await openEditor(page, files);
	const feature = (name) => workbench.locator(`[data-feature='${name}']`).first();
	const state = (name) => feature(name).locator("wa-badge").first();

	await runCommand(workbench, "Silo: Show Work");

	// Planned: under way while some of it is there, not started while none is; parked, listed with why.
	await expect(state("Subtracting")).toHaveText("under way", { "timeout": 30_000 });
	await expect(state("Dividing")).toHaveText("not started");
	await expect(feature("(parked)")).toContainText("Graphing: after the math");
	// (and a question still to decide about it, a person's)
	await expect(feature("(parked)").locator("wa-badge", { "hasText": "decision" })).toHaveCount(1);
	await expect(feature("(parked)")).toContainText("Bars or lines?");
	await expect(feature("Adding")).toHaveCount(0);

	// Its tests run from there, green: built, and the view says to make it active.
	await feature("Subtracting").locator("wa-button[aria-label=\"Run Subtracting's tests\"]").click();
	await expect(state("Subtracting")).toHaveText("built", { "timeout": 90_000 });
	await expect(feature("Subtracting")).toContainText("make it active");

	// A test that fails is its feature's work.
	await runCommand(workbench, "Features and Tests: Show");
	await workbench.locator("wa-button[aria-label='Run add.test.mjs']").click();
	await runCommand(workbench, "Silo: Show Work");
	await expect(feature("Adding")).toContainText("1 test failed in its latest run", { "timeout": 90_000 });
	await expect(feature("Adding").locator("wa-badge", { "hasText": "adds" })).toHaveCount(1);
	await expect(workbench.locator(".wt")).toContainText("Work: 1 failing, 2 planned (1 not started, 1 built); 1 parked.");
});
