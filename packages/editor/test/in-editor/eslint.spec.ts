// ESLint, as a person has it: the editor's ESLint lints a file as it's opened, with the editor's config and then the
// workspace's, and what it finds is in Problems (D-49). Runs in the editor: Run File.
import { expect, test } from "@playwright/test";

import { codeOf, openEditor, openFile, openTerminal, previewWindows, problems, READABLE_TERMINAL, retype, runCommand, writesAllowed } from "./editor";

// (a workspace's package, whose eslint.config.js is an ES module; it installs nothing to lint)
function linting(name) {
	return JSON.stringify({
		"name": name,
		"type": "module"
	}, undefined, 2) + "\n";
}

// (the settings lib's .vscode has, which fix on save and name vscode-eslint as the formatter: ESLint here is that extension)
const FIX_ON_SAVE = JSON.stringify({
	"[javascript]": {
		"editor.codeActionsOnSave": { "source.fixAll.eslint": "explicit" },
		"editor.defaultFormatter": "dbaeumer.vscode-eslint",
		"editor.formatOnSave": true
	}
}, undefined, 2) + "\n";

test("ESLint lints a file as it's opened, with the editor's config, and what it finds is in Problems", async ({ page }) => {
	const workbench = await openEditor(page, {
		"unused.js": "const unused = 1;\n"
	});

	await openFile(workbench, "unused.js");

	const rows = await problems(workbench);

	await expect(rows.filter({ "hasText": "no-unused-vars" })).toHaveCount(1, { "timeout": 240_000 });
});

test("A TypeScript file is linted, its types read, in a workspace with no tsconfig.json", async ({ page }) => {
	const workbench = await openEditor(page, {
		"later.ts": "export async function later(): Promise<number> {\n\treturn 1;\n}\n\nlater();\n"
	});

	await openFile(workbench, "later.ts");

	await expect((await problems(workbench)).filter({ "hasText": "no-floating-promises" })).toHaveCount(1, { "timeout": 240_000 });
});

// (changed by a program, not in the editor: ESLint isn't given their text)
for (const [given, project] of [["a tsconfig.json", { "tsconfig.json": "{ \"compilerOptions\": { \"module\": \"esnext\", \"moduleResolution\": \"bundler\", \"strict\": true, \"target\": \"esnext\" } }\n" }], ["no tsconfig.json", {}]] as const) {
	test(`What's found in a file follows the files it imports, as a program changes and makes them, with ${given}`, async ({ page }) => {
		const workbench = await openEditor(page, {
			...READABLE_TERMINAL,
			...project,
			".silo/policy.json": writesAllowed("/workspace"),
			"change.mjs": "import * as fs from \"node:fs\";\n\nfs.writeFileSync(\"given.ts\", \"export declare function given(): Promise<void>;\\n\");\nfs.writeFileSync(\"late.ts\", \"export declare function late(): Promise<void>;\\n\");\n",
			"given.ts": "export declare function given(): void;\n",
			"use.ts": "import { given } from \"./given\";\nimport { late } from \"./late\";\n\ngiven();\nlate();\nalert(\"said\");\n"
		});

		await openFile(workbench, "use.ts");

		const rows = await problems(workbench);

		await expect(rows.filter({ "hasText": "no-alert" })).toHaveCount(1, { "timeout": 240_000 });
		await expect(rows.filter({ "hasText": "no-floating-promises" })).toHaveCount(0);

		const { input } = await openTerminal(workbench);

		await input.pressSequentially("node change.mjs\n");
		await problems(workbench);
		await expect(rows.filter({ "hasText": "no-floating-promises" })).toHaveCount(2, { "timeout": 60_000 });
	});
}

test("A workspace's config comes after the editor's, so where they differ the workspace's wins", async ({ page }) => {
	const workbench = await openEditor(page, {
		"package.json": linting("layered"),
		// (the editor's config leaves no-console off)
		"eslint.config.js": "export default [{ \"rules\": { \"no-console\": \"error\" } }];\n",
		"said.js": "console.log(\"said\");\n"
	});

	await openFile(workbench, "said.js");

	const rows = await problems(workbench);

	await expect(rows.filter({ "hasText": "no-console" })).toHaveCount(1, { "timeout": 240_000 });
});

test("What ESLint can fix in a file is fixed as it's saved, with ESLint as the formatter", async ({ page }) => {
	const workbench = await openEditor(page, {
		".vscode/settings.json": FIX_ON_SAVE,
		"fixed.js": "var fixed = 1;\n"
	});

	await openFile(workbench, "fixed.js");

	// (ESLint loaded, so the save doesn't wait on it)
	await expect((await problems(workbench)).filter({ "hasText": "no-var" })).toHaveCount(1, { "timeout": 240_000 });

	await retype(workbench, "var again = 2;");

	// (no-var's fix, then prefer-const's)
	await expect(workbench.locator(".editor-instance .view-lines").first()).toContainText("const again = 2;", { "timeout": 30_000 });
	// (a formatter that isn't there is said in the notification center, without a toast)
	await runCommand(workbench, "Notifications: Show Notifications");
	await expect(workbench.locator(".notifications-center")).toBeVisible({ "timeout": 10_000 });
	await expect(workbench.locator(".notifications-center .notification-list-item", { "hasText": "not available" })).toHaveCount(0);
});

test("A file whose cursor moves as it's saved is saved, with what ESLint fixed", async ({ page }) => {
	const workbench = await openEditor(page, {
		"package.json": linting("moved"),
		".vscode/settings.json": FIX_ON_SAVE,
		// (a rule that takes a while, so the cursor moves while the file's formatted)
		"eslint.config.js": "const slow = {\n\tcreate() {\n\t\tconst until = Date.now() + 300;\n\n\t\twhile (Date.now() < until);\n\n\t\treturn {};\n\t}\n};\n\nexport default [{ \"plugins\": { \"own\": { \"rules\": { \"slow\": slow } } }, \"rules\": { \"no-var\": \"error\", \"own/slow\": \"error\" } }];\n",
		"moved.js": `var moved = "${"-".repeat(200)}";\n`
	});

	await openFile(workbench, "moved.js");
	await expect((await problems(workbench)).filter({ "hasText": "no-var" })).toHaveCount(1, { "timeout": 240_000 });

	// (fixed, and not yet written, for the 300 ms it's formatted. The first fix can take longer than a save waits for it, 2 s,
	// so the file's saved as it is: saved again then)
	await expect(async () => {
		await codeOf(workbench).press("ControlOrMeta+s");
		await expect.poll(async () => workbench.locator(".tab.dirty").count(), { "intervals": [20], "timeout": 5000 }).toBe(1);
	}).toPass({ "timeout": 60_000 });

	// (VS Code gives up its formatting as the cursor moves, and the save with it)
	await codeOf(workbench).press("ArrowRight");

	await expect(workbench.locator(".tab.dirty")).toHaveCount(0, { "timeout": 10_000 });
	await expect(workbench.locator(".editor-instance .view-lines").first()).toContainText("const moved");
});

test("A save before ESLint has loaded is made as the file is, while ESLint goes on loading", async ({ page }) => {
	const workbench = await openEditor(page, {
		"package.json": linting("early"),
		".vscode/settings.json": FIX_ON_SAVE,
		// (a config that takes a minute to load)
		"eslint.config.js": "await new Promise((resolve) => {\n\tsetTimeout(resolve, 60_000);\n});\n\nexport default [{ \"rules\": { \"no-var\": \"error\" } }];\n",
		"early.js": "let early = 1;\n"
	});

	await openFile(workbench, "early.js");
	await codeOf(workbench).press("ControlOrMeta+a");
	await codeOf(workbench).pressSequentially("var early = 0;");
	await codeOf(workbench).press("ControlOrMeta+s");

	await expect(workbench.locator(".tab.dirty")).toHaveCount(0, { "timeout": 10_000 });
	await expect(workbench.locator(".editor-instance .view-lines").first()).toContainText("var early = 0;");
});

// (as an editor served in the editor asks for them, not to make its own: its other absolute addresses are its server's)
test("a page served in the editor has the editor's ESLint bundle, and what its workbench is made from, at the editor's address", async ({ page }) => {
	const workbench = await openEditor(page, {
		...READABLE_TERMINAL,
		"serve.mjs": [
			"import { createServer } from \"node:http\";",
			"",
			"createServer((request, response) => {",
			"\tresponse.writeHead(200, { \"content-type\": \"text/html\" });",
			"\tresponse.end(request.url === \"/\"",
			// eslint-disable-next-line webawesome/no-html-in-strings -- it's the page of the program the test runs
			"\t\t? `<body><script type=module>const at = async (path) => (await fetch(location.pathname.split(\"/__virtual__/\")[0] + path)).text(); document.body.textContent = await at(\"/__vscode__/eslint/made-by.json\") + \" \" + JSON.parse(await at(\"/__vscode__/made-from.json\"))[\"packages/editor/build.ts\"] + \" \" + await at(\"/other\");</script>`",
			"\t\t: \"its server's\");",
			"}).listen(4321, () => console.log(\"listening\"));",
			""
		].join("\n")
	});
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("node serve.mjs\n");
	await expect(output).toContainText("listening", { "timeout": 60_000 });
	await runCommand(workbench, "Preview: Open a Window onto a Port");
	await expect(workbench.locator(".quick-input-list .monaco-list-row", { "hasText": ":4321" })).toBeVisible({ "timeout": 15_000 });
	await workbench.locator(".quick-input-widget input").first().press("Enter");
	await expect(previewWindows(page).frameLocator("iframe").locator("body")).toHaveText(/^"[\da-f]{12}" [\da-f]{12} its server's$/u, { "timeout": 60_000 });
});
