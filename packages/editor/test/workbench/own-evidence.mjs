/**
 * The editor in use keeps what its own code ran (shell/own-evidence.ts): every build counts statements, so when its page
 * is hidden (and every ten minutes) it keeps what its realms ran since as a run, "This editor, as used", where its own
 * files are the workspace's at the version that ran — and nowhere else. Hiding a page is the window's to do, not the
 * page's: so outside the editor.
 *
 *   node --test --test-global-setup=test/architecture-harness.mjs test/workbench/own-evidence.mjs
 */
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { sharedSession } from "../architecture-harness.mjs";

const session = sharedSession("own-evidence");
const OWN = "packages/editor/shell/own-evidence.ts";

const hide = async () => session.page.evaluate(() => {
	Object.defineProperty(document, "visibilityState", { "configurable": true, "get": () => "hidden" });
	document.dispatchEvent(new Event("visibilitychange"));
	delete document.visibilityState;
});

const usedRuns = async () => {
	const found = [];

	for (const file of (await session.request("files.glob", { "pattern": ".silo/runs/*.jsonl" }, 30_000)).files) {
		// (a line as files.read gives it: its start, which has its title, runtime and files)
		found.push(...(await session.request("files.read", { "path": file }, 30_000)).content.split("\n").filter((line) => line.includes("\"title\":\"This editor, as used\"")));
	}

	return found;
};

test("hidden, it keeps what it ran as a run only where its own files are open, on their own source", async () => {
	assert.equal(await session.page.evaluate(() => "__evidence" in globalThis), true, "the build counts");

	// (none of its files here: kept nowhere)
	await hide();
	await new Promise((resolve) => { setTimeout(resolve, 8000); });
	assert.deepEqual(await usedRuns(), [], "nothing kept in a workspace that isn't the editor's");

	// (its own file, as it ran: kept on it)
	await session.request("files.write", { "path": OWN, "content": readFileSync(new URL(`../../../../${OWN}`, import.meta.url), "utf8") }, 30_000);
	await hide();

	const run = await session.eventually("the editor's run, kept", async () => (await usedRuns()).find((line) => line.includes(`"${OWN}":`)), 60_000);

	assert.match(run, /"runtime":"browser"/u);

	assert.doesNotMatch(run, /"packages\/editor\/shell\/shell\.tsx":/u, "only its files here at the version that ran");

	// (what was seen committed, the counts beside it under .silo/local, which isn't searched)
	const [evidence] = (await session.request("files.glob", { "pattern": `.silo/evidence/**/${OWN}.jsonl` }, 30_000)).files;

	assert.ok(evidence !== undefined, "what ran, on the file");
	assert.match((await session.request("files.read", { "path": evidence.replace(".silo/evidence/", ".silo/local/evidence/") }, 30_000)).content, /"kind":"reached"/u);
	await session.request("files.delete", { "path": "packages" }, 30_000);
});
