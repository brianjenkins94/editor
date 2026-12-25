/**
 * A spec run from the terminal, as any program is (F-88): its page is a preview window, it serves a package of its own
 * workspace, and what that package's page ran is kept as the test's, with what the spec ran itself (run/worker.ts).
 *
 *   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/specs-as-programs.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { linesAt, sharedSession } from "../architecture-harness";

const session = sharedSession("specs-as-programs");
const { ask } = session;

test("a spec run from the terminal drives a page of its workspace's, fails as it fails, and what the page ran is kept as its test's", async () => {
	await ask("files.write", { "path": "asprogram/package.json", "content": "{ \"name\": \"asprogram\", \"scripts\": { \"dev\": \"vite\" } }\n" });
	await ask("files.write", { "path": "asprogram/index.html", "content": "<!doctype html><html><body><output></output><script type=\"module\" src=\"/src/main.ts\"></script></body></html>\n" });
	await ask("files.write", { "path": "asprogram/src/main.ts", "content": "const said: string = \"ready\";\n\ndocument.querySelector(\"output\")!.textContent = said;\n" });
	await ask("files.write", {
		"path": "asprogram/app.spec.ts",
		"content": [
			"import { expect, test } from \"@playwright/test\";",
			"",
			"let served;",
			"",
			"test.beforeAll(async () => {",
			"\tserved = await globalThis.__editorServe(\"asprogram\");",
			"});",
			"",
			"test.afterAll(async () => served.stop());",
			"",
			"test(\"says it's ready\", async ({ page }) => {",
			"\tawait page.goto(served.url);",
			"\tawait expect(page.locator(\"output\")).toHaveText(\"ready\", { \"timeout\": 60_000 });",
			"\t// (a function handed to the page goes without its types, as Node's does)",
			"\texpect(await page.evaluate(() => document.querySelector<HTMLOutputElement>(\"output\")!.value)).toBe(\"ready\");",
			"});",
			"",
			"test(\"fails\", () => {",
			"\texpect(1).toBe(2);",
			"});",
			""
		].join("\n")
	});

	const answer = await session.request("terminal.run", { "line": "timeout 60 node asprogram/app.spec.ts" }, 70_000);

	assert.equal(answer.exitCode, 1, JSON.stringify(answer));
	assert.match(answer.output, /✔ says it's ready/u);
	assert.match(answer.output, /✖ fails/u);

	const [kept] = await session.eventually("the run kept", async () => {
		const runs = (await linesAt(session, ".silo/local/raw/*.jsonl")).filter(({ entry }) => entry === "asprogram/app.spec.ts");

		return runs.length > 0 && runs;
	}, 60_000);

	assert.deepEqual(kept.tests.map(({ id, outcome }) => [id, outcome]), [
		["asprogram/app.spec.ts#says it's ready", "pass"],
		["asprogram/app.spec.ts#fails", "fail"]
	]);

	// (the page's module is the test's, at the version it ran: the server's own run keeps it apart, as a preview's)
	assert.ok(Object.hasOwn(kept.files, "asprogram/src/main.ts"), JSON.stringify(kept));

	const reached = await session.eventually("what its page ran, kept", async () => {
		const lines = await linesAt(session, ".silo/local/evidence/**/*.tsval.*/asprogram/src/main.ts.jsonl");

		return lines.length > 0 && lines;
	}, 60_000);

	assert.ok(reached.some(({ kind, w }) => kind === "reached" && w >= 1), JSON.stringify(reached));
	await ask("files.delete", { "path": "asprogram" });
});
