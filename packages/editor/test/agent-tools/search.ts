/**
 * The workspace searched as a person and an extension search it: findFiles' globs (as files_glob asks them), Quick Open,
 * Find in Files (the component's workspace-search.ts).
 *
 *   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/search.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { sharedSession } from "../architecture-harness";

const session = sharedSession("search");
const { ask } = session;

test("search: findFiles honours its globs; Quick Open and Find in Files find what's there", async () => {
	await ask("files.write", { "path": "search/a.ts", "content": "export const needle = 1;\n" });
	await ask("files.write", { "path": "search/b.md", "content": "a needle here too\n" });
	await ask("files.write", { "path": "search/deep/c.ts", "content": "export const hay = 2;\n" });

	// findFiles, as files_glob asks it
	assert.deepEqual((await ask("files.glob", { "pattern": "search/**/*.ts" })).files.toSorted(), ["search/a.ts", "search/deep/c.ts"]);
	assert.deepEqual((await ask("files.glob", { "pattern": "search/*" })).files.toSorted(), ["search/a.ts", "search/b.md"], "a glob's files only, not every file");

	// Quick Open: a file by a fuzzy piece of its path.
	const view = session.workbench();

	await session.command("Go to File...");

	const quick = view.locator(".quick-input-widget .quick-input-box input").first();

	await quick.pressSequentially("srchdeepc");
	await session.eventually("c.ts offered", async () => (await view.locator(".quick-input-list .monaco-list-row", { "hasText": "c.ts" }).count() > 0
		? true
		: undefined), 30_000);
	await quick.press("Escape");

	// Find in Files: the text, in the files to include and not in those to exclude.
	await session.command("Search: Find in Files");

	const search = view.locator(".search-view");

	await search.locator(".search-widget .search-container textarea").first().pressSequentially("needle");

	if (await search.locator(".file-types.includes").isHidden()) {
		await search.locator(".query-details .more").click();
	}

	await search.locator(".file-types.includes input").fill("search/**");
	await search.locator(".file-types.excludes input").fill("*.md");
	await search.locator(".file-types.excludes input").press("Enter");

	const results = view.locator(".search-view .monaco-list-row");

	await session.eventually("a.ts in the results", async () => (await results.filter({ "hasText": "a.ts" }).count() > 0
		? true
		: undefined), 30_000);
	// (what the search found as the text was typed, before the exclusion was, can still be up)
	await session.eventually("no excluded file in the results", async () => (await results.filter({ "hasText": "b.md" }).count() === 0 && await results.filter({ "hasText": "a.ts" }).count() > 0
		? true
		: undefined), 10_000);
	assert.equal(await results.filter({ "hasText": "c.ts" }).count(), 0, "a file without it isn't a result");
});
