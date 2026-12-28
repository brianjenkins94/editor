// A package's code made ready to run is made once, for every run after, one after a reload too (F-48).
//
//   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/ready-code.ts
import assert from "node:assert/strict";
import { test } from "node:test";

import { sharedSession } from "../architecture-harness";

const session = sharedSession("ready-code");
const { ask } = session;

// What's on disk of ms's: a file for each time a run made some.
const kept = async () => session.page.evaluate(`(async function() {
	const packages = await (await navigator.storage.getDirectory()).getDirectoryHandle("packages");
	const files = [];

	for await (const [name, folder] of packages) {
		if (/^ms@.*\\.ready-/u.test(name)) {
			for await (const [file] of folder) {
				files.push(file);
			}
		}
	}

	return files.sort();
})()`) as Promise<string[]>;

async function run(): Promise<void> {
	const { output } = await session.request("terminal.run", { "line": "node day.mjs" }, 90_000);

	assert.match(output, /a day is 86400000/u);
	// (what a run made is kept a second after)
	await session.page.waitForTimeout(3000);
}

test("a package's code made ready to run is there after a reload, and isn't made again", { "timeout": 180_000 }, async () => {
	await ask("files.write", { "path": "package.json", "content": "{ \"type\": \"module\", \"dependencies\": { \"ms\": \"^2\" } }\n" });
	await ask("files.write", { "path": "day.mjs", "content": "import ms from \"ms\";\n\nconsole.log(\"a day is\", ms(\"1d\"));\n" });
	await run();

	const before = await kept();

	assert.ok(before.length > 0);
	// (the workspace is in the browser's storage by then)
	await session.page.reload();
	await session.eventually("the editor again", async () => ask("terminal.state", { "lines": 2 }).then(() => true, () => undefined), 60_000);
	await run();
	assert.deepEqual(await kept(), before);
});
