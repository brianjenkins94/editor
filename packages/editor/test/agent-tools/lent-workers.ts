/**
 * An editor opened in the page parses with the page's own BABLR workers, and lints with its ESLint, and starts neither
 * (F-240): its own would be up to four of about 40 MB, and one of about 260. Closed as it waits, it leaves them free for
 * the page's own.
 */
import * as assert from "node:assert/strict";
import { test } from "node:test";
import { sharedSession } from "../architecture-harness";
import { openedEditor, workersNamed } from "../opened-editor";

const session = sharedSession("lent-workers");
// (each has files of the same names, linted by rules and types of its own)
const project = "{ \"compilerOptions\": { \"strict\": true, \"noEmit\": true, \"target\": \"esnext\", \"module\": \"esnext\", \"moduleResolution\": \"bundler\" } }\n";
const linted = (type: string, alert: string) => ({
	"eslint.config.js": `export default [{ "files": ["**/*.ts"], "rules": { "ts/no-floating-promises": "error", "no-alert": "${alert}" } }];\n`,
	"tsconfig.json": project,
	"given.ts": `export declare function given(): ${type};\n`,
	"use.ts": "import { given } from \"./given\";\n\ngiven();\nalert(\"said\");\n"
});
const SEEDED = JSON.stringify({
	...linted("void", "error"),
	"parses/one.ts": "export const one = 1;\n",
	"parses/two.ts": "export const two = 2;\n"
});

// (BABLR's are numbered)
const parsers = async (): Promise<number> => (await workersNamed(session.page, /^\d+\b/u)).length;

const found = async (): Promise<string[]> => (await session.request("code.problems", { "paths": ["use.ts"] }, 60_000)).problems.filter((each) => each.source === "eslint").map(({ code }) => code);

test("an editor opened in the page parses and lints with the page's workers, and closed as it does, leaves them free", { "timeout": 180_000 }, async () => {
	const { page } = session;

	for (const [path, content] of Object.entries({ ...linted("Promise<void>", "off"), "parses/own.ts": "export const own = 1;\n" })) {
		await session.ask("files.write", { "path": path, "content": content });
	}

	assert.deepEqual(await found(), ["ts/no-floating-promises"]);
	await session.request("bablr.check", { "path": "parses" }, 60_000);

	const own = await parsers();

	assert.notEqual(own, 0);

	const [linter] = await workersNamed(page, /^eslint\b/u);

	await linter.evaluate(`addEventListener("message", function({ data }) {
		if (data.joins !== undefined) {
			self.joined = new WeakRef(data.workspace);
		}
	})`);

	const lent = () => linter.evaluate("self.joined?.deref()?.byteLength ?? 0") as Promise<number>;

	const { opened, close } = await openedEditor(page, `?instance=opened&seed=${encodeURIComponent(await page.evaluate("URL.createObjectURL(new Blob([" + JSON.stringify(SEEDED) + "]))"))}`);
	const box = opened.locator(".quick-input-widget");

	async function check(): Promise<void> {
		await opened.locator(".monaco-workbench").press("F1");
		await box.locator("input").first().fill(">BABLR: Check Which Files Parse");
		await box.locator(".monaco-list-row").first().waitFor();
		await box.locator("input").first().press("Enter");
		await box.getByText("The folder, from the workspace's root").waitFor({ "timeout": 30_000 });
		await box.locator("input").first().fill("parses");
		await box.locator("input").first().press("Enter");
	}

	await opened.getByRole("treeitem", { "name": "parses" }).first().waitFor({ "timeout": 60_000 });
	await check();
	await opened.locator(".notification-toast").getByText("BABLR parses 2 of 2 files in parses").waitFor({ "timeout": 60_000 });
	assert.equal(await parsers(), own);

	const problems = opened.locator(".markers-panel");

	await opened.getByRole("treeitem", { "name": "use.ts" }).first().dblclick();
	await opened.locator(".monaco-workbench").press("ControlOrMeta+Shift+M");
	await problems.getByText("no-alert").waitFor({ "timeout": 60_000 });
	assert.equal(await problems.getByText("no-floating-promises").count(), 0);
	assert.equal((await workersNamed(page, /^eslint\b/u)).length, 1);
	assert.notEqual(await lent(), 0);

	// (their two hubs linked for that alone, as the architecture says they may be)
	const violations = await session.request("architecture.violations", {}, 60_000);

	assert.deepEqual(violations, []);

	await check();
	await close();
	await session.ask("files.write", { "path": "parses/after.ts", "content": "export const after = 1;\n" });

	const { files, parsed } = await session.request("bablr.check", { "path": "parses" }, 60_000);

	assert.deepEqual({ files, parsed }, { "files": 2, "parsed": 2 });
	await session.ask("files.write", { "path": "use.ts", "content": "import { given } from \"./given\";\n\nvoid given();\n" });
	assert.deepEqual(await found(), []);

	// Its workspace's memory is let go with it. (room asked for makes the worker collect what nothing holds)
	for (let tries = 0; tries < 8 && await lent() !== 0; tries += 1) {
		await linter.evaluate("{ for (let each = 0; each < 20; each += 1) { new Uint8Array(100_000_000); } }");
		await page.waitForTimeout(500);
	}

	assert.equal(await lent(), 0);
});
