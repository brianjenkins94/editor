// Architecture conformance, as a person checks it (workbench/architecture-check.ts): Check the Architecture holds what
// every context reported, Run File's worker's file calls too, to shared/architecture-model.ts. Runs in the editor: Run
// Spec.
import { expect, test } from "@playwright/test";

import { openEditor, openTerminal, READABLE_TERMINAL, runCommand } from "./editor.mjs";

test("after a file runs, Check the Architecture finds nothing it doesn't allow, the run's file calls among what it checked", async ({ page }) => {
	const workbench = await openEditor(page, {
		...READABLE_TERMINAL,
		"count.ts": "import { readFileSync } from \"node:fs\";\n\nconsole.log(\"read \" + String(readFileSync(\"count.ts\", \"utf8\").length));\n"
	});
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("node count.ts\n");
	await expect(output).toContainText(/read \d+/u, { "timeout": 30_000 });

	await runCommand(workbench, "Check the Architecture");

	const checked = workbench.locator(".panel .output-view, .panel [id*='output'] .view-lines").first();
	// (one line a channel, more than the panel shows: the filter finds each)
	const filter = workbench.locator(".part.panel .viewpane-filter input").first();

	await filter.fill("allow");
	await expect(checked).toContainText("Nothing the architecture doesn't allow", { "timeout": 15_000 });
	await filter.fill("run ⇄");
	await expect(checked).toContainText("run ⇄ zenfs");
});
