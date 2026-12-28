/**
 * An editor opened in the page has the files of the page's own once a person asks for them (F-220): what either changes,
 * a program of either's too, the other has, and only the page's own keeps them.
 */
import * as assert from "node:assert/strict";
import { test } from "node:test";
import { sharedSession } from "../architecture-harness";
import { openedEditor, workersNamed } from "../opened-editor";

const session = sharedSession("outer-files");
const FILES = {
	".silo/policy.json": JSON.stringify({
		"version": 1,
		"rules": [
			{
				"when": {
					"logicalType_id": "all",
					"predicates": [
						{ "target_id": "capability", "operator_id": "is", "argument": "fs:write" },
						{ "target_id": "resource", "operator_id": "starts_with", "argument": "/workspace" }
					]
				},
				"then": [
					{ "action_id": "allow" }
				]
			}
		]
	}),
	"copy.mjs": "import * as fs from \"node:fs\";\n\nfs.writeFileSync(\"copied.txt\", fs.readFileSync(\"said.txt\"));\n",
	"said.txt": "one\n",
	"use.ts": "alert(\"said\");\n"
};

const write = async (path: string, content: string) => session.ask("files.write", { "path": path, "content": content });
const read = async (path: string): Promise<string | undefined> => session.page.frames().find((frame) => frame.url().includes("host.html")).evaluate(`globalThis.__workspaceFs.provider.readFile({ "path": "/workspace/${path}" }).then((bytes) => new TextDecoder().decode(bytes.slice()), () => undefined)`);

async function until<T>(ask: () => Promise<T>, wanted: T): Promise<void> {
	const given = Date.now() + 30_000;
	let got = await ask();

	while (JSON.stringify(got) !== JSON.stringify(wanted) && Date.now() < given) {
		await session.page.waitForTimeout(200);
		got = await ask();
	}

	assert.deepEqual(got, wanted);
}

test("an editor opened in the page has the page's own files once they're asked for, and each has what the other changes", { "timeout": 180_000 }, async () => {
	const { page } = session;

	for (const [path, content] of Object.entries(FILES)) {
		await write(path, content);
	}

	const { opened, close } = await openedEditor(page, "?instance=opened");
	const box = opened.locator(".quick-input-widget");

	async function command(name: string): Promise<void> {
		await opened.locator(".monaco-workbench").press("F1");
		await box.locator("input").first().fill(`>${name}`);
		await box.locator(".monaco-list-row").getByText(name).first().click();
	}

	await opened.locator(".monaco-workbench .explorer-folders-view").waitFor({ "timeout": 60_000 });
	assert.equal(await opened.getByRole("treeitem", { "name": "said.txt" }).count(), 0);
	await command("Files: Open the Files of the Editor This One Is In");
	await opened.getByRole("button", { "name": "Open Them" }).click();
	await opened.getByRole("treeitem", { "name": "said.txt" }).first().waitFor({ "timeout": 60_000 });

	// A program in the opened editor runs on them as they are, and what it writes is there for the page's own.
	const run = async (): Promise<void> => opened.locator(".xterm-helper-textarea").first().pressSequentially("node copy.mjs\n");

	await command("Terminal: Create New Terminal");
	await opened.locator(".xterm-helper-textarea").first().waitFor({ "state": "attached" });
	await run();
	await until(async () => read("copied.txt"), "one\n");
	await write("said.txt", "two\n");
	await opened.getByRole("treeitem", { "name": "copied.txt" }).first().waitFor();
	await run();
	await until(async () => read("copied.txt"), "two\n");

	// One saved in the opened editor is saved in the page's own, which keeps it in the browser, and it alone.
	await opened.getByRole("treeitem", { "name": "use.ts" }).first().dblclick();
	await opened.locator(".view-lines").getByText("alert").first().click();
	await opened.locator(".monaco-workbench").press("ControlOrMeta+End");
	await page.keyboard.type("// both");
	await opened.locator(".monaco-workbench").press("ControlOrMeta+S");
	await until(async () => (await read("use.ts")).includes("// both"), true);

	const kept = async (name: string): Promise<boolean> => page.evaluate(`new Promise((resolve) => {
		const opening = indexedDB.open(${JSON.stringify(name)});

		opening.onsuccess = () => {
			const db = opening.result;

			if (!db.objectStoreNames.contains("files")) {
				db.close();
				resolve(false);

				return;
			}

			const asked = db.transaction("files").objectStore("files").getKey("/workspace/use.ts");

			asked.onsuccess = () => {
				db.close();
				resolve(asked.result !== undefined);
			};
		};
	})`);

	await until(async () => kept("workspace-fs"), true);
	assert.equal(await kept("instance:opened:workspace-fs"), false);

	// They're linted as the one project they are, and nothing crosses between the two that the architecture doesn't say may.
	await opened.locator(".squiggly-warning, .squiggly-error").first().waitFor({ "timeout": 60_000 });
	assert.equal((await workersNamed(page, /^eslint\b/u)).length, 1);
	assert.deepEqual(await session.request("architecture.violations", {}, 60_000), []);

	await close();
	await write("said.txt", "three\n");
	assert.equal(await read("said.txt"), "three\n");
});
