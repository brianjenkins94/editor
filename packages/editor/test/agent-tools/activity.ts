// What the editor has under way, in the bar above it (shell/activity.tsx, F-228): what's going and how the last went, what
// waits on the person, and the list behind it, which stops one and shows where one is.
//
//   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/activity.ts
import assert from "node:assert/strict";
import { test } from "node:test";

import { sharedSession } from "../architecture-harness";

const session = sharedSession("activity");
const { ask } = session;

test("the line says what's going and how it went, and its list stops one", async () => {
	const line = session.page.locator("activity-line");
	const row = (title: string) => session.page.locator("toolbar-popover:has(activity-line) activity-row", { "hasText": title });

	await ask("files.write", { "path": "doing/long.mjs", "content": "setInterval(() => undefined, 1000);\n" });
	await ask("files.write", { "path": "doing/bad.mjs", "content": "process.exit(3);\n" });

	const long = ask("run.file", { "path": "doing/long.mjs" });

	await line.locator("[title*='long.mjs']").waitFor({ "timeout": 30_000 });
	assert.equal(await line.locator("wa-spinner").isVisible(), true);
	// (and nothing of VS Code's says it a second time)
	assert.equal(await session.workbench().locator(".notification-toast").count(), 0);

	await line.click();
	await row("long.mjs").locator("icon-button[label=Stop]").click();
	await long;
	await row("long.mjs").getByText("stopped", { "exact": true }).waitFor({ "timeout": 10_000 });
	assert.equal(await line.locator("wa-spinner").count(), 0);

	await ask("run.file", { "path": "doing/bad.mjs" });
	await line.getByText("failed with 3").waitFor({ "timeout": 10_000 });
	await session.page.keyboard.press("Escape");
});

test("a suggestion and a run's question wait on the person, and the list shows where", async () => {
	const { page } = session;
	const line = page.locator("activity-line");
	const row = (title: string) => page.locator("toolbar-popover:has(activity-line) activity-row", { "hasText": title });

	await ask("files.write", { "path": "doing/writes.mjs", "content": "import * as fs from \"node:fs\";\n\nfs.writeFileSync(\"/workspace/doing/out.txt\", \"1\");\n" });
	await ask("files.write", { "path": "doing/add.mjs", "content": "export function add(one, other) {\n\tglobalThis.took = one;\n\n\treturn one + other;\n}\n" });
	await ask("files.write", { "path": "doing/add.test.mjs", "content": "import assert from \"node:assert\";\nimport { test } from \"node:test\";\nimport { add } from \"./add.mjs\";\n\ntest(\"adds\", () => { assert.equal(add(1, 2), 3); });\n" });
	assert.equal((await ask("run.file", { "path": "doing/add.test.mjs" })).exit, 0);
	await session.open("doing/add.mjs");
	await session.workbench().locator(".editor-instance .native-edit-context").first().press("ControlOrMeta+s");
	await line.getByText("1 for you").waitFor({ "timeout": 60_000 });

	const asked = await ask("run.file", { "path": "doing/writes.mjs" });

	assert.ok(asked.asking !== undefined, JSON.stringify(asked));
	await line.getByText("2 for you").waitFor({ "timeout": 10_000 });
	await line.click();
	await row("1 suggestion").waitFor();
	await row("/workspace/doing/out.txt").locator("icon-button[label='Show it']").click();
	await session.workbench().locator(".tab.active", { "hasText": "writes.mjs" }).waitFor({ "timeout": 10_000 });

	// (TypeScript's server is loaded for the first file opened, and says so until it has)
	await line.click();
	await row("Loading TypeScript").waitFor({ "state": "detached", "timeout": 60_000 });
	await page.keyboard.press("Escape");

	// answered, it's no longer theirs
	await ask("debug.decide", { "choice": "deny", "session": asked.asking.session });
	await line.getByText("1 for you").waitFor({ "timeout": 30_000 });
});

test("a server that's running isn't what's going on", async () => {
	const line = session.page.locator("activity-line");

	await ask("files.write", { "path": "doing/server.mjs", "content": "import * as http from \"node:http\";\n\nhttp.createServer((_, response) => { response.end(\"ok\"); }).listen(4322);\n" });
	void ask("run.file", { "path": "doing/server.mjs" }).catch(() => undefined);

	const row = session.page.locator("toolbar-popover:has(activity-line) activity-row", { "hasText": "server.mjs" });

	await line.click();
	await row.getByText("running", { "exact": true }).waitFor({ "timeout": 30_000 });
	await line.locator("wa-spinner").waitFor({ "state": "detached", "timeout": 10_000 });
	await row.locator("icon-button[label=Stop]").click();
	await row.getByText("stopped", { "exact": true }).waitFor({ "timeout": 10_000 });
	await session.page.keyboard.press("Escape");
});

test("what an extension says it does is gone once it is over", async () => {
	const { page } = session;
	const rows = page.locator("toolbar-popover:has(activity-line) activity-row");

	await session.command("History: What Nothing Ran…");
	// (its list, or, while TypeScript still reads the program, that it isn't read yet)
	await session.workbench().getByText(/What nothing ran: \d+|read yet: TypeScript/u).first().waitFor({ "timeout": 60_000 });
	// (what's over within a second is never shown: one still said to be going would be by now)
	await page.waitForTimeout(2000);
	assert.equal(await rows.and(page.locator(":not([label])")).count(), 0);
	await page.keyboard.press("Escape");
});

test("as the editor starts, the line counts the steps it goes through, then says it's ready", async () => {
	const { page } = session;
	const line = page.locator("activity-line");

	await page.reload({ "waitUntil": "commit" });
	await line.getByText(/^\d of 5/u).waitFor({ "timeout": 30_000 });
	assert.equal(await line.getByText("Nothing going").count(), 0);
	await line.getByText("Ready", { "exact": true }).waitFor({ "timeout": 60_000 });
	await line.getByText(/^in \d+ s$/u).waitFor();
});
