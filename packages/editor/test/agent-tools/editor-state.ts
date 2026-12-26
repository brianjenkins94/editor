// What a person has in front of them, as an agent they say "this" to reads it (F-39): the file open, the lines they
// selected, what they haven't saved, and what the Problems view lists.
//
//   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/editor-state.ts
import assert from "node:assert/strict";
import { test } from "node:test";

import { sharedSession } from "../architecture-harness";

const session = sharedSession("editor-state");
const { ask } = session;

test("an agent reads which file a person has open, what they selected and haven't saved, and the problems they see", async () => {
	await ask("files.write", { "path": "seen/first.ts", "content": "export const first = 1;\n" });
	await ask("files.write", { "path": "seen/total.ts", "content": "const prices = [1, 2];\nconst total: string = prices.length;\nconsole.log(total);\n" });
	await session.open("seen/first.ts");
	await session.open("seen/total.ts");

	const code = session.page.frames().find((frame) => frame.url().includes("/__vscode__/host.html")).locator(".editor-instance .native-edit-context").first();

	// (typed at the end and not saved, then the first line and the second selected)
	await code.press("ControlOrMeta+End");
	await code.pressSequentially("// mine");
	await code.press("ControlOrMeta+Home");
	await code.press("Shift+ArrowDown");
	await code.press("Shift+End");

	const state = await session.eventually("the selection", async () => {
		const now = await ask("editor.state", {});

		return now.active?.selected.length > 0 && now;
	}, 10_000);

	assert.equal(state.active.path, "seen/total.ts");
	assert.deepEqual(state.active.selected, [
		{ "from": 1, "to": 2, "text": "const prices = [1, 2];\nconst total: string = prices.length;" }
	]);
	assert.deepEqual([state.active.visible[0].from, state.active.line], [1, 2]);
	assert.deepEqual(state.unsaved, ["seen/total.ts"]);

	const shown = state.tabs.find(({ active }) => active);

	assert.deepEqual([shown.path, shown.dirty], ["seen/total.ts", true], JSON.stringify(state.tabs));

	// (TypeScript's: ESLint has its own to say, and either may be first)
	const { errors, found } = await session.eventually("the problem listed", async () => {
		const now = await ask("editor.problems", { "path": "seen" });
		const typed = now.problems.find(({ "code": said }) => said === "2322");

		return typed !== undefined && { "errors": now.errors, "found": typed };
	}, 120_000);

	assert.ok(errors >= 1);
	assert.deepEqual([found.path, found.line, found.severity], ["seen/total.ts", 2, "error"]);
	assert.equal((await ask("editor.problems", { "path": "elsewhere" })).total, 0);

	await code.press("ControlOrMeta+s");
	await session.eventually("it saved", async () => (await ask("editor.state", {})).unsaved.length === 0, 30_000);
	await ask("files.delete", { "path": "seen" });
});
