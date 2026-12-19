/**
 * An agent's run isn't the person's to step (run/session.ts): a breakpoint the person set doesn't stop it, and it shows
 * no debug toolbar.
 *
 *   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/agent-run-breakpoints.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { sharedSession } from "../architecture-harness";

const session = sharedSession("agent-run-breakpoints");

test("an agent's run goes past the person's breakpoint", async () => {
	await session.request("files.write", { "path": "two.ts", "content": "console.log(\"one\");\nconsole.log(\"two\");\n" }, 30_000);

	// (as the person sets one: the file open, the cursor on its second line, F9)
	const workbench = session.page.frames().find((frame) => frame.url().includes("/__vscode__/host.html"));
	const row = workbench.locator("[role='treeitem'][aria-level='1'][aria-label='two.ts']");

	await row.waitFor({ "timeout": 60_000 });
	await row.dblclick();

	const code = workbench.locator(".editor-instance .native-edit-context").first();

	await code.waitFor({ "state": "attached", "timeout": 30_000 });
	await code.press("ArrowDown");
	await code.press("F9");
	await workbench.locator(".codicon-debug-breakpoint").first().waitFor({ "timeout": 10_000 });

	const answer = await session.request("run.file", { "path": "two.ts", "timeoutMs": 20_000 }, 60_000);

	assert.deepEqual(answer, {
		"output": ["one", "two"],
		"exit": 0
	});
	assert.equal(await workbench.locator(".debug-toolbar").isVisible(), false);
});
