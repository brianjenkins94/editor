// A program in the terminal has a terminal: it edits a line, reads each key, knows its size, and leaves what it never read
// to the prompt (F-186). Runs in the editor: Run File.
import { expect, test } from "@playwright/test";

import { openEditor, openTerminal, READABLE_TERMINAL } from "./editor";

/* eslint-disable no-template-curly-in-string -- the programs own templates, written as they are */
const FILES = {
	...READABLE_TERMINAL,
	"asks.mjs": "import { createInterface } from \"node:readline/promises\";\n\nconst lines = createInterface({ \"input\": process.stdin, \"output\": process.stdout });\nconst name = await lines.question(\"name? \");\nconst again = await lines.question(\"again? \");\n\nlines.close();\nconsole.log(`hello ${name} and ${again}`);\n",
	// (as a prompt that lists choices does)
	"picks.mjs": "import { emitKeypressEvents } from \"node:readline\";\n\nconst choices = [\"one\", \"two\", \"three\"];\nlet at = 0;\n\nemitKeypressEvents(process.stdin);\nprocess.stdin.setRawMode(true);\nprocess.stdin.on(\"keypress\", (text, key) => {\n\tif (key.name === \"down\") {\n\t\tat += 1;\n\t} else if (key.name === \"return\") {\n\t\tprocess.stdin.setRawMode(false);\n\t\tprocess.stdin.pause();\n\t\tconsole.log(`picked ${choices[at]}`);\n\t}\n});\nconsole.log(`choose, in ${process.stdout.columns > 20 && process.stdout.rows > 1}`);\n",
	// (each way a program starts one on its own terminal: waited for, beside it, and through npm's script)
	"starts.mjs": "import { spawn, spawnSync } from \"node:child_process\";\nimport { once } from \"node:events\";\nimport { createInterface } from \"node:readline/promises\";\n\nconst inherit = { \"stdio\": \"inherit\" };\n\nspawnSync(\"node\", [\"asks.mjs\"], inherit);\nawait once(spawn(\"npm\", [\"run\", \"pick\"], inherit), \"exit\");\nconsole.log(`piped ${spawnSync(\"node\", [\"tells.mjs\"], { \"encoding\": \"utf8\" }).stdout.trim()}`);\n\nconst lines = createInterface({ \"input\": process.stdin, \"output\": process.stdout });\n\nconsole.log(`parent ${await lines.question(\"and you? \")}`);\nlines.close();\n",
	// (the npm it starts, allowed, so the run doesn't stop to ask: D-16)
	".silo/policy.json": JSON.stringify({
		"version": 1,
		"rules": [
			{
				"when": {
					"logicalType_id": "all",
					"predicates": [
						{ "target_id": "capability", "operator_id": "is", "argument": "exec" }
					]
				},
				"then": [
					{ "action_id": "allow" }
				]
			}
		]
	}),
	"package.json": JSON.stringify({
		"type": "module",
		"scripts": { "pick": "node picks.mjs" }
	}),
	"waits.mjs": "console.log(\"waiting\");\nsetTimeout(() => console.log(\"waited\"), 2000);\n",
	"tells.mjs": "console.log(`${process.stdin.isTTY} ${process.stdout.isTTY}`);\n"
};
/* eslint-enable no-template-curly-in-string */

test("a program that asks for a line has it edited as a shell's is, with the lines before it on the arrows", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("node asks.mjs\n");
	await expect(output).toContainText("name? ", { "timeout": 60_000 });
	await input.pressSequentially("Aax");
	await input.press("Backspace");
	await input.press("ArrowLeft");
	await input.pressSequentially("d\n");
	await expect(output).toContainText("again? ", { "timeout": 15_000 });
	await input.press("ArrowUp");
	await input.press("Enter");
	await expect(output).toContainText("hello Ada and Ada", { "timeout": 15_000 });
});

test("a program that takes each key picks from a list with the arrows, and the prompt is the shell's again after", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("node picks.mjs\n");
	await expect(output).toContainText("choose, in true", { "timeout": 60_000 });
	await input.press("ArrowDown");
	await input.press("Enter");
	await expect(output).toContainText("picked two", { "timeout": 15_000 });
	await input.pressSequentially("node tells.mjs; echo | node tells.mjs | cat\n");
	await expect(output).toContainText("true true", { "timeout": 60_000 });
	await expect(output).toContainText("false false", { "timeout": 60_000 });
});

test("what a program starts on its terminal asks there itself, waited for or not, and the terminal is the program's again after", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("node starts.mjs\n");
	await expect(output).toContainText("name? ", { "timeout": 60_000 });
	await input.pressSequentially("Ada\n");
	await expect(output).toContainText("again? ", { "timeout": 15_000 });
	await input.press("ArrowUp");
	await input.press("Enter");
	await expect(output).toContainText("hello Ada and Ada", { "timeout": 15_000 });
	await expect(output).toContainText("choose, in true", { "timeout": 60_000 });
	await input.press("ArrowDown");
	await input.press("Enter");
	await expect(output).toContainText("picked two", { "timeout": 15_000 });
	await expect(output).toContainText("piped false false", { "timeout": 60_000 });
	await expect(output).toContainText("and you? ", { "timeout": 15_000 });
	await input.pressSequentially("me\n");
	await expect(output).toContainText("parent me", { "timeout": 15_000 });
});

test("a line typed while a program runs that never reads it is the prompt's", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("node waits.mjs\n");
	await expect(output).toContainText("waiting", { "timeout": 60_000 });
	await input.pressSequentially("echo typed $((40 + 2)) ahead\n");
	await expect(output).toContainText("typed 42 ahead", { "timeout": 15_000 });
});
