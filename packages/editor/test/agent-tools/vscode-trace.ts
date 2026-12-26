// What VS Code says while it works (F-118), as an agent opens the trace.
//
//   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/vscode-trace.ts
import assert from "node:assert/strict";
import { test } from "node:test";

import { sharedSession } from "../architecture-harness";

const session = sharedSession("vscode-trace");
const { ask } = session;

test("Trace a VS Code Component: what it says as a file is saved, which nothing kept before, for a while", async () => {
	const host = session.page.frames().find((frame) => frame.url().includes("/__vscode__/host.html"));
	const code = host.locator(".editor-instance .native-edit-context").first();
	const said = (text: string) => session.printed().filter((line) => line.startsWith("[workbench]") && line.includes("[text file model]") && line.includes(text));

	await ask("files.write", { "path": "traced/said.txt", "content": "a\n" });
	await session.open("traced/said.txt");
	await code.press("ControlOrMeta+End");
	await code.pressSequentially("b");
	assert.deepEqual(said("doSave"), []);

	const opened = await ask("vscode.trace", { "component": "Text File Model", "seconds": 5 });

	assert.equal(opened.tracing, "Text File Model");
	await assert.rejects(ask("vscode.trace", { "component": "extension host" }), /a trace is open/u, "one at a time");
	await code.press("ControlOrMeta+s");
	await session.eventually("the save, told by VS Code", async () => said("doSave").some((line) => line.includes("traced/said.txt")), 30_000);

	await session.eventually("it closed, and another opens", async () => ask("vscode.trace", { "component": "text file model", "seconds": 1 }).then(() => true, () => false), 30_000);
	await assert.rejects(ask("vscode.trace", { "component": " " }), /takes \{ component/u);
	await ask("files.delete", { "path": "traced" });
});
