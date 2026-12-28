// Architecture conformance, as a person checks it (workbench/architecture/architecture-check.ts): Check the Architecture holds what
// every context reported, Run File's worker's file calls too, to shared/architecture-model.ts. Runs in the editor: Run
// Spec.
import { expect, test } from "@playwright/test";

import { openEditor, openTerminal, READABLE_TERMINAL, runCommand } from "./editor";

test("after a file runs, Check the Architecture finds nothing it doesn't allow, the run's file calls among what it checked", async ({ page }) => {
	const workbench = await openEditor(page, {
		...READABLE_TERMINAL,
		"count.ts": "import { readFileSync } from \"node:fs\";\n\nconsole.log(\"read \" + String(readFileSync(\"count.ts\", \"utf8\").length));\n"
	});
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("node count.ts\n");
	await expect(output).toContainText(/read \d+/u, { "timeout": 30_000 });

	const checked = workbench.locator(".panel .output-view, .panel [id*='output'] .view-lines").first();
	// (one line a channel, more than the panel shows: the filter finds each)
	const filter = workbench.locator(".part.panel .viewpane-filter input").first();

	// (the run's report crosses the hub apart from its end, so it can come after "read": checked again, as a person would)
	for (let tries = 1; tries <= 5; tries += 1) {
		await runCommand(workbench, "Check the Architecture");
		await filter.fill("run ⇄");

		const ran = expect(checked).toContainText("run ⇄ zenfs", { "timeout": 5000 });

		if (tries === 5) {
			await ran;
		} else if (await ran.then(() => true, () => false)) {
			break;
		}
	}

	// (what the program read itself told apart from what the runtime read to run it; the panel draws a space as U+00A0)
	await expect(checked).toContainText(/run\s⇄\szenfs:.*program\s·\sread/u);
	await expect(checked).toContainText(/run\s⇄\szenfs:.*runtime\s·\s/u);

	// (the web worker extension host's handshake, which only monaco's probes report, D-43)
	await filter.fill("exthost-iframe");
	await expect(checked).toContainText(/RPC\sMessagePort\shandoff/u);

	await filter.fill("allow");
	await expect(checked).toContainText("Nothing the architecture doesn't allow", { "timeout": 15_000 });
});
