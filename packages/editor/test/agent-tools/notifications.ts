// What the notification center holds, read as a person reads it there (F-39).
//
//   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/notifications.ts
import assert from "node:assert/strict";
import { test } from "node:test";

import { sharedSession } from "../architecture-harness";

const session = sharedSession("notifications");
const { ask } = session;

test("an agent reads what the notification center says, as a formatter the settings name that isn't there", async () => {
	await session.request("files.write", {
		"path": ".vscode/settings.json",
		"content": JSON.stringify({
			"[javascript]": { "editor.defaultFormatter": "nobody.absent", "editor.formatOnSave": true }
		}, undefined, 2) + "\n"
	}, 30_000);
	// (made, then saved through the editor, so format on save looks for the formatter: a new file is only written. Saved
	// again until it says so: VS Code only looks once it has read the settings again and JavaScript's formatter is
	// registered, and a save before then formats, or does nothing, and says nothing)
	await session.request("files.write", { "path": "formatted.js", "content": "console.log(\"made\");\n" }, 30_000);

	let said = [];

	for (let saves = 1, until = Date.now() + 30_000; Date.now() < until && !said.some((each) => each.message.includes("nobody.absent")); saves += 1) {
		await session.request("files.write", { "path": "formatted.js", "content": `console.log("formatted ${saves}");\n` }, 30_000);
		await new Promise(function(resolve) {
			setTimeout(resolve, 500);
		});
		said = await ask("notifications.list", {});
	}

	const absent = said.find((each) => each.message.includes("nobody.absent"));

	assert.ok(absent !== undefined, JSON.stringify(said).slice(0, 1500));
	assert.match(absent.message, /configured as formatter but not available/u);
});
