// What the notification center holds, read as a person reads it there (F-39).
//
//   node --test --test-global-setup=test/architecture-harness.mjs test/agent-tools/notifications.mjs
import assert from "node:assert/strict";
import { test } from "node:test";

import { sharedSession } from "../architecture-harness.mjs";

const session = sharedSession("notifications");
const { ask } = session;

test("an agent reads what the notification center says, as a formatter the settings name that isn't there", async () => {
	await session.request("files.write", {
		"path": ".vscode/settings.json",
		"content": JSON.stringify({
			"[javascript]": { "editor.defaultFormatter": "nobody.absent", "editor.formatOnSave": true }
		}, undefined, 2) + "\n"
	}, 30_000);
	// (made, then saved through the editor, so format on save looks for the formatter: a new file is only written)
	await session.request("files.write", { "path": "formatted.js", "content": "console.log(\"made\");\n" }, 30_000);
	await session.request("files.write", { "path": "formatted.js", "content": "console.log(\"formatted\");\n" }, 30_000);

	let said = [];

	for (const until = Date.now() + 30_000; Date.now() < until && !said.some((each) => each.message.includes("nobody.absent"));) {
		await new Promise(function(resolve) {
			setTimeout(resolve, 500);
		});
		said = await ask("notifications.list", {});
	}

	const absent = said.find((each) => each.message.includes("nobody.absent"));

	assert.ok(absent !== undefined, JSON.stringify(said).slice(0, 1500));
	assert.match(absent.message, /configured as formatter but not available/u);
});
