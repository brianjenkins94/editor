// A call a run stops at (packages/editor/run/gate.ts), answered in the Margin. Runs in the editor: Run File.
import { expect, test } from "@playwright/test";

import { codeOf, devApp, openEditor, openFile, openTerminal, previewWindows, problems, retype } from "./editor";

test("A call is given a value in its place, once at its stop, then on every run by a rule", async ({ page }) => {
	const workbench = await openEditor(page, { "makes.ts": "import { mkdtempSync } from \"node:fs\";\n\nconsole.log(\"made \" + mkdtempSync(\"out-\"));\n" });
	const output = workbench.locator(".repl");
	const asked = workbench.locator(".pane-item", { "hasText": "mkdtempSync" }).first();
	const input = workbench.locator(".quick-input-widget input[type='text'], .quick-input-widget input:not([type])").first();
	const picker = workbench.locator(".quick-input-widget");
	const option = (text) => workbench.locator(".quick-input-list .monaco-list-row", { "hasText": text }).first();

	await openFile(workbench, "makes.ts");
	await codeOf(workbench).press("F5");
	await asked.getByText("Give…").click({ "timeout": 30_000 });
	await expect(picker).toContainText("returns", { "timeout": 15_000 });
	await input.fill("this-once");
	await input.press("Enter");
	await expect(output).toContainText("made this-once", { "timeout": 30_000 });

	// Once was once: it stops again, where a rule is made.
	await codeOf(workbench).press("F5");
	await asked.getByText("Rule…").click({ "timeout": 30_000 });
	await option("Every fs:write call").click({ "timeout": 15_000 });
	await option("Give a value…").click({ "timeout": 15_000 });
	await expect(picker).toContainText("returns", { "timeout": 15_000 });
	await input.fill("by-a-rule");
	await input.press("Enter");
	await expect(output).toContainText("made by-a-rule", { "timeout": 30_000 });

	// The rule gives it from then on, without stopping.
	await retype(workbench, "import { mkdtempSync } from \"node:fs\"; console.log(\"then \" + mkdtempSync(\"out-\"));");
	await codeOf(workbench).press("F5");
	await expect(output).toContainText("then by-a-rule", { "timeout": 30_000 });

	// And nothing was made.
	await expect(workbench.locator(".explorer-folders-view")).not.toContainText("out-");
});

test("A program's fetch stops its run before it's made, as the code says it will, and a command's line does too", async ({ page }) => {
	const workbench = await openEditor(page, { "asks.ts": "import { execFileSync } from \"node:child_process\";\n\nconst { name } = await (await fetch(\"https://asked.example/user\")).json();\n\nconsole.log(\"hello \" + name);\nexport const push = () => execFileSync(\"git\", [\"push\"]);\n" });
	const asked = workbench.locator(".pane-item", { "hasText": "https://asked.example/user" }).first();
	const input = workbench.locator(".quick-input-widget input[type='text'], .quick-input-widget input:not([type])").first();

	await openFile(workbench, "asks.ts");
	await problems(workbench);

	const filter = workbench.locator(".part.panel .viewpane-filter input").first();
	const problem = (text) => workbench.locator(".markers-panel .monaco-list-row", { "hasText": text }).first();

	// (each filtered to: the panel draws only the rows it has room for, and the file's errors go above its warnings)
	await filter.fill("net: fetch");
	await expect(problem("net: fetch → https://asked.example/user")).toContainText("asks", { "timeout": 60_000 });
	await filter.fill("exec: execFileSync");
	await expect(problem("exec: execFileSync → git push")).toContainText("asks", { "timeout": 15_000 });

	await codeOf(workbench).press("F5");
	await asked.getByText("Give…").click({ "timeout": 30_000 });
	await expect(workbench.locator(".quick-input-widget")).toContainText("returns", { "timeout": 15_000 });
	await input.fill("{ \"name\": \"whoever was typed\" }");
	await input.press("Enter");
	await expect(workbench.locator(".repl")).toContainText("hello whoever was typed", { "timeout": 30_000 });
});

test("What the project's own policy has decided, its page does with nobody asked: a fetch given a value, a peer connection made", async ({ page }) => {
	const workbench = await openEditor(page, {
		...devApp("given", "before"),
		"given/src/main.ts": "const { name } = await (await fetch(\"https://given.example/user\")).json();\nconst { type } = await new RTCPeerConnection().createOffer({ \"offerToReceiveAudio\": true });\n\ndocument.querySelector(\"#app\")!.textContent = [name, \"an \" + type].join(\", and \");\n",
		".silo/policy.json": JSON.stringify({
			"version": 1,
			"rules": [
				{
					"when": {
						"logicalType_id": "all",
						"predicates": [
							{ "target_id": "capability", "operator_id": "is", "argument": "net" }
						]
					},
					"then": [
						{
							"action_id": "give",
							"target_id": "result",
							"argument": { "name": "by a rule" }
						}
					]
				},
				{
					"when": {
						"logicalType_id": "all",
						"predicates": [
							{ "target_id": "capability", "operator_id": "is", "argument": "net.webrtc" }
						]
					},
					"then": [
						{ "action_id": "allow" }
					]
				}
			]
		})
	});
	const { input } = await openTerminal(workbench);

	await input.pressSequentially("cd given && vite\n");
	await expect(previewWindows(page).first().frameLocator("iframe").locator("#app")).toHaveText("by a rule, and an offer", { "timeout": 90_000 });
});

test("A preview's fetch nothing has decided is asked about in its window, and denied there it isn't made", async ({ page }) => {
	const workbench = await openEditor(page, {
		...devApp("asked", "before"),
		"asked/src/main.ts": "document.querySelector(\"#app\")!.textContent = await fetch(\"https://asked.example/user\").then(() => \"made\", () => \"refused\");\n"
	});
	const { input } = await openTerminal(workbench);

	await input.pressSequentially("cd asked && vite\n");

	const shown = previewWindows(page).first();
	const asking = shown.locator("action-callout");

	await expect(asking).toContainText("This app wants to reach https://asked.example", { "timeout": 90_000 });
	await asking.locator("wa-button[value=deny]").click();
	await expect(shown.frameLocator("iframe").locator("#app")).toHaveText("refused", { "timeout": 30_000 });
	await expect(asking).toHaveCount(0);
});

test("A question goes with the page that asked it", async ({ page }) => {
	const workbench = await openEditor(page, {
		...devApp("leaving", "unused"),
		"leaving/src/main.ts": "document.querySelector(\"#app\")!.textContent = \"asks\";\nif (location.search === \"\") {\n\tvoid fetch(\"https://asked.example/user\").catch(() => undefined);\n}\n"
	});
	const { input } = await openTerminal(workbench);

	await input.pressSequentially("cd leaving && vite\n");

	const shown = previewWindows(page).first();

	await expect(shown.locator("action-callout")).toContainText("https://asked.example", { "timeout": 90_000 });
	await shown.frameLocator("iframe").locator("body").evaluate(() => {
		location.search = "?quiet";
	});
	await expect(shown.locator("action-callout")).toHaveCount(0, { "timeout": 15_000 });
	await expect(shown.frameLocator("iframe").locator("#app")).toHaveText("asks", { "timeout": 30_000 });
});

test("A question from a covered window comes to the front, and the keyboard stays where it was", async ({ page }) => {
	const workbench = await openEditor(page, { ...devApp("asking", "asks"), ...devApp("over", "covers") });

	for (const folder of ["asking", "over"]) {
		const { input } = await openTerminal(workbench);

		await input.pressSequentially(`cd /workspace/${folder} && vite\n`);
		await expect(previewWindows(page)).toHaveCount(folder === "asking" ? 1 : 2, { "timeout": 90_000 });
	}

	const covered = previewWindows(page).first();
	const focused = async () => page.evaluate(() => document.activeElement.getAttribute("title"));

	await expect(covered.frameLocator("iframe").locator("#app")).toHaveText("asks", { "timeout": 90_000 });
	await page.locator("iframe[title='editor']").focus();
	expect(await focused()).toBe("editor");
	await covered.frameLocator("iframe").locator("body").evaluate(() => {
		void fetch("https://asked.example/user").catch(() => undefined);
	});
	await expect(covered.locator("action-callout")).toContainText("https://asked.example", { "timeout": 30_000 });
	expect(await focused()).toBe("editor");
	// (a click on what another window covers isn't made)
	await covered.locator("action-callout wa-button[value=deny]").click();
	await expect(covered.locator("action-callout")).toHaveCount(0);
});

test("A program is given its arguments on every run, from the line that reads them", async ({ page }) => {
	const workbench = await openEditor(page, { "argued.ts": "console.log(JSON.stringify(process.argv.slice(2)));\n" });
	const code = codeOf(workbench);

	await openFile(workbench, "argued.ts");
	await workbench.locator(".lightBulbWidget").first().click({ "timeout": 30_000 });
	await workbench.locator(".action-widget .monaco-list-row", { "hasText": "Give the program its arguments" }).click({ "timeout": 30_000 });

	const input = workbench.locator(".quick-input-widget input[type='text'], .quick-input-widget input:not([type])").first();

	await expect(workbench.locator(".quick-input-widget")).toContainText("argued.ts's arguments", { "timeout": 15_000 });
	await input.fill("CA \"two words\"");
	await input.press("Enter");
	await expect(workbench.locator(".explorer-folders-view")).toContainText(".silo", { "timeout": 15_000 });
	await code.press("F5");
	await expect(workbench.locator(".repl")).toContainText("[\"CA\",\"two words\"]", { "timeout": 30_000 });
});

test("A package's write goes on where its baseline knows the package to write, and is asked about where it doesn't", async ({ page }) => {
	const writes = (file) => `const { writeFileSync } = require("fs");\n\nexports.write = () => writeFileSync("${file}", "written");\n`;
	const workbench = await openEditor(page, {
		"uses.ts": "import { write as known } from \"known-writer\";\nimport { write as stranger } from \"stranger\";\n\nknown();\nstranger();\n",
		"node_modules/known-writer/package.json": "{ \"name\": \"known-writer\", \"version\": \"1.0.0\", \"main\": \"index.js\" }\n",
		"node_modules/known-writer/index.js": writes("by-known.txt"),
		"node_modules/stranger/package.json": "{ \"name\": \"stranger\", \"version\": \"1.0.0\", \"main\": \"index.js\" }\n",
		"node_modules/stranger/index.js": writes("by-stranger.txt"),
		// (kept as written: the baseline isn't synced here, which would read each package from npm)
		".silo/baseline.json": "{ \"packages\": { \"known-writer\": { \"version\": \"1.0.0\", \"caps\": [\"fs:write\"] }, \"stranger\": { \"version\": \"1.0.0\", \"caps\": [\"fs:read\"] } } }\n",
		".vscode/settings.json": "{ \"silo.baseline\": false }\n"
	});

	await openFile(workbench, "uses.ts");
	await codeOf(workbench).press("F5");
	const asked = workbench.locator(".pane-item", { "hasText": "by-stranger.txt" }).first();

	await expect(asked).toBeVisible({ "timeout": 60_000 });
	await expect(workbench.locator(".pane-item", { "hasText": "by-known.txt" })).toHaveCount(0);

	// (allowed, the run ends, and both packages' files are there)
	await asked.getByText("Allow").first().click();
	await expect(workbench.locator(".explorer-folders-view")).toContainText("by-known.txt", { "timeout": 30_000 });
	await expect(workbench.locator(".explorer-folders-view")).toContainText("by-stranger.txt");
});

test("A package's write made once the program's own code has run is asked about where the program last was, its file opened", async ({ page }) => {
	// (as ESLint's jiti asks to write its cache from a config load npx's program only started)
	const workbench = await openEditor(page, {
		"starts.ts": "import { later } from \"later-writer\";\n\nlater();\n",
		"node_modules/later-writer/package.json": "{ \"name\": \"later-writer\", \"version\": \"1.0.0\", \"main\": \"index.js\" }\n",
		"node_modules/later-writer/index.js": "const { writeFileSync } = require(\"fs\");\n\nexports.later = () => setTimeout(() => writeFileSync(\"by-later.txt\", \"written\"), 10);\n",
		".silo/baseline.json": "{ \"packages\": { \"later-writer\": { \"version\": \"1.0.0\", \"caps\": [\"fs:read\"] } } }\n",
		// (READABLE_TERMINAL's setting too)
		".vscode/settings.json": "{ \"silo.baseline\": false, \"terminal.integrated.gpuAcceleration\": \"off\" }\n"
	});

	// (from the terminal, as npx runs ESLint: no file is open for the question to be on until the stop opens one)
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("node starts.ts\n");
	await expect(output).toContainText("node starts.ts");
	const asked = workbench.locator(".pane-item", { "hasText": "by-later.txt" }).first();

	await expect(asked).toBeVisible({ "timeout": 120_000 });
	await asked.getByText("Allow").first().click();
	await expect(workbench.locator(".explorer-folders-view")).toContainText("by-later.txt", { "timeout": 30_000 });
});

test("A request through node:https stops its run and asks, as a fetch does", async ({ page }) => {
	const workbench = await openEditor(page, { "gets.ts": "import { get } from \"node:https\";\n\nget(\"https://asked.example/user\", (response) => console.log(\"status \" + String(response.statusCode)));\n" });

	await openFile(workbench, "gets.ts");
	await codeOf(workbench).press("F5");
	await expect(workbench.locator(".pane-item", { "hasText": "https://asked.example/user" }).first()).toBeVisible({ "timeout": 60_000 });
});

test("A program's WebSocket stops its run and asks before it connects", async ({ page }) => {
	const workbench = await openEditor(page, { "listens.ts": "const socket = new WebSocket(\"wss://asked.example/feed\");\n\nsocket.onmessage = (event) => console.log(\"heard \" + String(event.data));\n" });

	await openFile(workbench, "listens.ts");
	await codeOf(workbench).press("F5");
	await expect(workbench.locator(".pane-item", { "hasText": "wss://asked.example/feed" }).first()).toBeVisible({ "timeout": 60_000 });
});
