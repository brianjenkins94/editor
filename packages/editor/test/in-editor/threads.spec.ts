// What a program's worker_threads do to the world is decided as the program's own calls are (F-188). Runs in the editor:
// Run Spec.
import { expect, test } from "@playwright/test";

import { codeOf, openEditor, openFile } from "./editor";

// (a program that waits on its threads as soon as it's started them, as synckit's does, hearing nothing until they're done, then says what each told it)
const WAITS = [
	"import { Worker } from \"node:worker_threads\";",
	"",
	"const done = new Int32Array(new SharedArrayBuffer(4));",
	"const said: string[] = [];",
	"",
	"for (const file of [\"one.txt\", \"two.txt\"]) {",
	"	const thread = new Worker(new URL(\"./writes.cjs\", import.meta.url), { \"workerData\": { file, done } });",
	"",
	"	thread.on(\"message\", (text) => {",
	"		said.push(text);",
	"		console.log(said.toSorted().join(\"; \"));",
	"	});",
	"}",
	"",
	"while (Atomics.load(done, 0) < 2) {",
	"	Atomics.wait(done, 0, Atomics.load(done, 0));",
	"}",
	"",
	"console.log(\"waited\");",
	""
].join("\n");

test("A thread's write is asked about where the program started it, though the program waits on it, one thread at a time", async ({ page }) => {
	const workbench = await openEditor(page, {
		"starts.ts": WAITS,
		"writes.cjs": [
			"const { writeFileSync } = require(\"node:fs\");",
			"const { write } = require(\"known-writer\");",
			"const { parentPort, workerData } = require(\"node:worker_threads\");",
			"",
			"let came = \"wrote\";",
			"",
			"write(\"known-\" + workerData.file);",
			"",
			"try {",
			"	writeFileSync(workerData.file, \"written\");",
			"} catch (error) {",
			"	came = error.code;",
			"}",
			"",
			"parentPort.postMessage([workerData.file, came].join(\" \"));",
			"Atomics.add(workerData.done, 0, 1);",
			"Atomics.notify(workerData.done, 0);",
			""
		].join("\n"),
		"node_modules/known-writer/package.json": "{ \"name\": \"known-writer\", \"version\": \"1.0.0\", \"main\": \"index.js\" }\n",
		"node_modules/known-writer/index.js": "const { writeFileSync } = require(\"fs\");\n\nexports.write = (file) => writeFileSync(file, \"known\");\n",
		".silo/baseline.json": "{ \"packages\": { \"known-writer\": { \"version\": \"1.0.0\", \"caps\": [\"fs:write\"] } } }\n",
		".vscode/settings.json": "{ \"silo.baseline\": false }\n"
	});
	const files = workbench.locator(".explorer-folders-view");
	const output = workbench.locator(".repl");
	const asked = (file: string) => workbench.locator(".pane-item", { "hasText": `/${file}` }).first();

	await openFile(workbench, "starts.ts");
	await codeOf(workbench).press("F5");

	// (whichever asked first is answered first, the other once it is)
	await expect(workbench.locator(".pane-item", { "hasText": "writeFileSync" }).first()).toBeVisible({ "timeout": 60_000 });

	const [first, second] = await asked("one.txt").isVisible()
		? ["one.txt", "two.txt"]
		: ["two.txt", "one.txt"];

	await expect(asked(second)).toHaveCount(0);
	await asked(first).getByText("Allow").first().click();
	await asked(second).getByText("Deny").first().click({ "timeout": 30_000 });
	await expect(output).toContainText("waited", { "timeout": 30_000 });
	await expect(output).toContainText([`${first} wrote`, `${second} EACCES`].toSorted().join("; "), { "timeout": 30_000 });
	await expect(files).toContainText(first);
	// (its package's, which its baseline knows it to make, was made unasked)
	await expect(files).toContainText(`known-${second}`);
	await expect(workbench.locator(".pane-item", { "hasText": "known-" })).toHaveCount(0);
});

test("A thread's fetch is asked about, and what the policy denies it isn't made", async ({ page }) => {
	const workbench = await openEditor(page, {
		"starts.ts": "import { Worker } from \"node:worker_threads\";\n\nnew Worker(new URL(\"./fetches.mjs\", import.meta.url)).on(\"message\", (text) => console.log(text));\n",
		"fetches.mjs": [
			"import { writeFileSync } from \"node:fs\";",
			"import { parentPort } from \"node:worker_threads\";",
			"",
			"let came = \"wrote\";",
			"",
			"try {",
			"	writeFileSync(\"denied.txt\", \"written\");",
			"} catch (error) {",
			"	came = error.code;",
			"}",
			"",
			"const fetched = await globalThis.fetch(\"https://asked.example/from-a-thread\").then((response) => response.text());",
			"",
			"parentPort.postMessage(came + \", then \" + JSON.stringify(fetched));",
			""
		].join("\n"),
		".silo/policy.json": JSON.stringify({
			"version": 1,
			"rules": [
				{
					"when": { "logicalType_id": "all", "predicates": [{ "target_id": "capability", "operator_id": "is", "argument": "fs:write" }] },
					"then": [{ "action_id": "deny" }]
				}
			]
		})
	});
	const asked = workbench.locator(".pane-item", { "hasText": "https://asked.example/from-a-thread" }).first();

	await openFile(workbench, "starts.ts");
	await codeOf(workbench).press("F5");
	await asked.getByText("Skip").first().click({ "timeout": 60_000 });
	await expect(workbench.locator(".repl")).toContainText("EACCES, then \"\"", { "timeout": 30_000 });
	await expect(workbench.locator(".explorer-folders-view")).not.toContainText("denied.txt");
});
