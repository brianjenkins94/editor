// The workspace's terminal, as a person has it: a new one from the palette, lines typed at its prompt, on the workspace's
// files, and its own commands. Runs in the editor: Run File.
import { expect, test } from "@playwright/test";

import { openEditor, openTerminal, READABLE_TERMINAL, runCommand } from "./editor";

const FILES = {
	...READABLE_TERMINAL,
	"hello.txt": "hello from the file\n",
	"args.js": "console.log(process.argv.slice(2).join(\" \"));\n",
	// (an app's entrypoint, as CLAUDE.md lays one out: a folder, run by its index)
	"greets/index.ts": `const name: string = process.argv[2];\n\nconsole.log(\`greets \${name}\`);\n`,
	"env.js": "console.log(\"greeting \" + process.env.GREETING + \", one \" + process.env.ONE + \", two \" + process.env.TWO);\n",
	// (what env.js reads from the folder it runs in, unless the shell says otherwise)
	".env": "GREETING=from the file\nTWO=2\n",
	// (a child node given an environment of its own, as a test runner gives its workers theirs)
	"parent.mjs": "import { spawnSync } from \"node:child_process\";\n\nspawnSync(\"node\", [\"env.js\"], { \"stdio\": \"inherit\", \"env\": { ...process.env, \"ONE\": \"from the parent\" } });\n",
	"fails.mjs": "import { writeFileSync } from \"node:fs\";\n\nwriteFileSync(\"wrote.txt\", \"wrote\\n\");\nconsole.error(\"it failed:\", { \"code\": 2 });\nprocess.exitCode = 2;\n",
	// (the writes fails.mjs and both.mjs make, allowed, so the run doesn't stop to ask: D-16)
	".silo/policy.json": JSON.stringify({
		"version": 1,
		"rules": [
			...["/workspace/wrote.txt", "/tmp/both.txt"].map((path) => ({
				"when": {
					"logicalType_id": "all",
					"predicates": [
						{ "target_id": "capability", "operator_id": "is", "argument": "fs:write" },
						{ "target_id": "resource", "operator_id": "is", "argument": path }
					]
				},
				"then": [
					{ "action_id": "allow" }
				]
			})),
			// (and the git remote.mjs starts)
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
	// (a package's tests, as this repository's are run: npm's script starts tsx, which starts node on each file)
	"sums/package.json": JSON.stringify({
		"name": "sums",
		"type": "module",
		"scripts": { "test": "tsx run.ts" }
	}),
	"sums/run.ts": `import { spawnSync } from "node:child_process";\n\nconst { status }: { "status": number } = spawnSync("node", ["--import", "tsx", "--test", "--test-force-exit", "sum.test.ts"], { "stdio": "inherit" });\n\nprocess.exitCode = status;\n`,
	"sums/sum.test.ts": `import assert from "node:assert";\nimport { test } from "node:test";\n\ntest("adds", () => assert.equal(1 + 1, 2));\ntest("subtracts", () => assert.equal(1 - 1, 1));\n`,
	// (a program lasts while a timer it set is to fire, as Node's process does)
	"wait.js": "console.log(\"waiting\");\nsetTimeout(function poll() {\n\tsetTimeout(poll, 1000);\n}, 1000);\n",
	// (read with read(), as ESLint reads --stdin: what it read says once its stdin ends)
	"drains.mjs": "let read = \"\";\n\nprocess.stdin.on(\"readable\", () => {\n\tfor (let chunk = process.stdin.read(); chunk !== null; chunk = process.stdin.read()) {\n\t\tread += chunk;\n\t}\n}).on(\"end\", () => console.log(\"drained: \" + read.trim()));\n",
	"reads.mjs": "console.log(\"ready\");\nprocess.stdin.setEncoding(\"utf8\");\nprocess.stdin.once(\"data\", (data) => {\n\tconsole.log(\"got: \" + data.trim());\n\tprocess.exit(0);\n});\n",
	// (a program's test making the remote it pushes to, with the terminal's git: D-46)
	"places.mjs": "import { execFileSync } from \"node:child_process\";\n\nconsole.log(\"ran in \" + execFileSync(\"pwd\", { \"cwd\": \"greets\", \"encoding\": \"utf8\" }).trim());\n",
	"remote.mjs": "import { execFileSync } from \"node:child_process\";\nimport { readFileSync } from \"node:fs\";\n\nexecFileSync(\"git\", [\"-c\", \"core.autocrlf=false\", \"init\", \"--quiet\", \"--bare\", \"--initial-branch=main\", \"/tmp/remote.git\"]);\nconsole.log(\"remote at \" + readFileSync(\"/tmp/remote.git/HEAD\", \"utf8\").trim());\n",
	// (one started without waiting, given its input, as git-push.ts's test answers a push with git http-backend)
	"piped.mjs": "import { spawn } from \"node:child_process\";\n\nconst child = spawn(\"cat\");\nlet heard = \"\";\n\nchild.stdout.on(\"data\", (chunk) => {\n\theard += chunk;\n});\nchild.on(\"close\", (code) => console.log(\"cat said \" + heard.trim() + \", \" + code));\nchild.stdin.end(\"piped\");\n",
	// (a server's framework counts on Node's order: a callback's ticks before the promise jobs it queued)
	"ticks.mjs": "const order = [];\n\nsetTimeout(() => {\n\tPromise.resolve().then(() => order.push(\"job\"));\n\tprocess.nextTick(() => order.push(\"tick\"));\n\tsetImmediate(() => {\n\t\tPromise.resolve().then(() => order.push(\"job\"));\n\t\tprocess.nextTick(() => order.push(\"tick\"));\n\t\tsetTimeout(() => console.log(\"in order: \" + order.join(\" \")), 5);\n\t});\n}, 1);\n",
	"serve.mjs": "import { createServer } from \"node:http\";\n\ncreateServer((request, response) => response.end(\"served\")).listen(4321, () => console.log(\"listening\"));\n"
};

test("a line typed at the prompt runs on the workspace's files, pipes and all, and what it says shows, as less shows a file", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("echo a.b-c_1 && cat hello.txt | tr a-z A-Z && less hello.txt\n");
	await expect(output).toContainText("HELLO FROM THE FILE", { "timeout": 15_000 });
	await expect(output).toContainText("a.b-c_1");
	await expect(output).toContainText("hello from the file");
});

test("a file the shell makes shows in the Explorer", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const { input } = await openTerminal(workbench);

	await input.pressSequentially("echo made > made.txt\n");
	await expect(workbench.getByRole("treeitem", { "name": "made.txt", "exact": true })).toBeVisible({ "timeout": 15_000 });
});

test("what node writes is the workspace's, and it ends with the exit code it set, as a command line that failed does", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("node fails.mjs; echo \"exited $?\"\n");
	await expect(output).toContainText("exited 2", { "timeout": 60_000 });
	await expect(output).toContainText(/it failed: \{ "?code"?: 2 \}/u);

	// (wrote.txt sorts last, below the rows that fit, and comes in as the Explorer refreshes: End goes to it once it's
	// there, as a person scrolls to it)
	const wrote = workbench.getByRole("treeitem", { "name": "wrote.txt", "exact": true });

	for (const until = Date.now() + 15_000; !await wrote.isVisible() && Date.now() < until;) {
		await workbench.getByRole("tree", { "name": "Files Explorer" }).press("End");
	}

	await expect(wrote).toBeVisible();
});

test("npm test runs a package's tests, what they print and their exit code its own", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const { input, output } = await openTerminal(workbench);

	// (kept, then the lines looked for: the terminal's few rows don't hold them all)
	await input.pressSequentially("cd sums && npm test > ran.txt; echo \"exited $?\"; grep -E 'adds|subtracts' ran.txt\n");
	await expect(output).toContainText("exited 1", { "timeout": 60_000 });
	await expect(output).toContainText("✔ adds");
	await expect(output).toContainText("✖ subtracts");
});

// npx runs a package's command as npm's node_modules/.bin holds it, and a script has it by its name: tsc is typescript's,
// which the folder depends on.
// (what it awaits holds nothing open, so only waiting for it keeps the run going, as Node does while it loads)
test("a package that awaits as it loads is waited for: by a program that imports it, and by npx, whose command it is", async ({ page }) => {
	const workbench = await openEditor(page, {
		...READABLE_TERMINAL,
		"package.json": JSON.stringify({ "name": "waiting", "type": "module" }),
		"node_modules/slow/package.json": JSON.stringify({
			"name": "slow",
			"version": "1.0.0",
			"type": "module",
			"main": "index.js",
			"bin": "index.js"
		}),
		"node_modules/slow/index.js": "export let word = \"early\";\n\nconst { port1, port2 } = new MessageChannel();\n\nawait new Promise((resolve) => { port1.onmessage = resolve; port2.postMessage(1); });\nword = \"loaded\";\nconsole.log(\"slow is \" + word);\n",
		"uses.ts": "import { word } from \"slow\";\n\nconst { word: again } = await import(\"slow\");\n\nconsole.log(\"uses \" + word + \" \" + again);\n"
	});
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("node uses.ts\n");
	await expect(output).toContainText("uses loaded loaded", { "timeout": 60_000 });
	await input.pressSequentially("clear; npx slow; echo exited $?\n");
	await expect(output).toContainText(/slow is loaded\s*exited 0/u, { "timeout": 60_000 });
});

test("npx and a script run a dependency's command, its package fetched from npm", async ({ page }) => {
	const workbench = await openEditor(page, {
		...READABLE_TERMINAL,
		"package.json": JSON.stringify({
			"name": "checks",
			"type": "module",
			"scripts": { "version": "echo is && tsc --version" },
			"devDependencies": { "typescript": "^6" }
		}, undefined, 2) + "\n"
	});
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("npx tsc --version\n");
	await expect(output).toContainText("Version 6.", { "timeout": 240_000 });

	await input.pressSequentially("npm run version | tr 'V' 'v'\n");
	await expect(output).toContainText(/is\s*version 6\./u, { "timeout": 60_000 });
});

test("code opens a file in the editor, history says what's been run, and what isn't here says what to do instead", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("code hello.txt\n");
	await expect(workbench.locator(".tab.active")).toContainText("hello.txt", { "timeout": 15_000 });

	await input.pressSequentially("python app.py\n");
	await expect(output).toContainText("no Python in a browser", { "timeout": 15_000 });

	await input.pressSequentially("history\n");
	await expect(output).toContainText("2  python app.py", { "timeout": 15_000 });
});

test("git commits what's added, on the editor's git, by who its config says", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("git config user.name Ada && git add hello.txt && git add . && git add . && git commit -m \"First words\" && git log\n");
	await expect(output).toContainText(/Author: Ada <[\s\S]*First words/u, { "timeout": 30_000 });
});

test("node runs a file with its arguments until it ends or Ctrl-C stops it, and ps lists it while it runs, for kill", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const first = await openTerminal(workbench);

	// (what's typed while a command runs goes to it: the next line waits for the prompt to come back)
	const prompted = async (said) => expect(first.output).toContainText(new RegExp(`${said}.*/workspace \\$\\s*$`, "u"), { "timeout": 60_000 });

	await first.input.pressSequentially("node args.js one two\n");
	await prompted("one two");

	await first.input.pressSequentially("node wait.js\n");
	await expect(first.output).toContainText("waiting", { "timeout": 60_000 });
	await first.input.press("Control+c");
	await prompted("waiting");
	await first.input.pressSequentially("echo $((6 * 7))\n");
	await expect(first.output).toContainText("42", { "timeout": 15_000 });

	await first.input.pressSequentially("clear && node wait.js\n");
	await expect(first.output).toContainText("waiting", { "timeout": 60_000 });

	const second = await openTerminal(workbench);

	await second.input.pressSequentially("ps\n");
	await expect(second.output).toContainText("wait.js", { "timeout": 15_000 });

	// (its one run running: a row wraps where the terminal is narrow)
	const [, id] = /([0-9a-f]{8})\s+running\b/u.exec(await second.output.textContent());

	await second.input.pressSequentially(`kill ${id} && ps\n`);
	await expect(second.output).toContainText("nothing is running", { "timeout": 15_000 });
});

test("what's typed while a command runs is the next line's, and lines pasted together run one after another", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("sleep 2; echo slept\n");
	await input.pressSequentially("echo after | tr a-z A-Z\n");
	await expect(output).toContainText(/slept[\s\S]*echo after[\s\S]*AFTER/u, { "timeout": 30_000 });

	await input.pressSequentially("echo one | tr a-z A-Z\necho two | tr a-z A-Z\n");
	await expect(output).toContainText(/ONE[\s\S]*TWO/u, { "timeout": 15_000 });
});

test("tsx runs a folder by its index", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("npx tsx greets someone\n");
	await expect(output).toContainText("greets someone", { "timeout": 60_000 });
});

test("node gives a program its folder's .env, and over it the shell's exported variables and those set on its line, and a node the program starts the environment it's given", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("export GREETING=hello\n");
	await input.pressSequentially("ONE=1 node env.js\n");
	await expect(output).toContainText("greeting hello, one 1, two 2", { "timeout": 60_000 });

	await input.pressSequentially("node parent.mjs\n");
	await expect(output).toContainText("greeting hello, one from the parent, two 2", { "timeout": 60_000 });
});

test("a server node starts is a service at its port, as ps lists it", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const first = await openTerminal(workbench);

	await first.input.pressSequentially("node serve.mjs\n");
	await expect(first.output).toContainText("listening", { "timeout": 60_000 });

	const second = await openTerminal(workbench);

	await second.input.pressSequentially("ps\n");
	// (its row, whatever the terminal's width wraps it to)
	await expect(second.output).toContainText(new RegExp([..."runningservice4321"].join("\\s*"), "u"), { "timeout": 15_000 });
});

test("what's typed in a terminal goes to the program it runs, not to another terminal's", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const first = await openTerminal(workbench);

	await first.input.pressSequentially("node reads.mjs\n");
	await expect(first.output).toContainText("ready", { "timeout": 60_000 });

	const second = await openTerminal(workbench);

	await second.input.pressSequentially("node reads.mjs\n");
	await expect(second.output).toContainText("ready", { "timeout": 60_000 });

	// (back to the first, as a person clicks its tab)
	await runCommand(workbench, "Terminal: Focus Previous Terminal");
	await workbench.locator(".xterm-helper-textarea:focus").pressSequentially("one\n");
	await expect(workbench.locator(".xterm-rows").filter({ "visible": true })).toContainText("got: one", { "timeout": 15_000 });
});

test("what's piped to a program is its stdin, which ends as the pipe does", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("echo one two | node drains.mjs\n");
	await expect(output).toContainText("drained: one two", { "timeout": 60_000 });
});

test("the shell and the programs it runs share /tmp", async ({ page }) => {
	const workbench = await openEditor(page, {
		...FILES,
		"both.mjs": "import { readFileSync, writeFileSync } from \"node:fs\";\n\nconst said = readFileSync(\"/tmp/both.txt\", \"utf8\");\n\nconsole.log(\"read\", said.trim());\nwriteFileSync(\"/tmp/both.txt\", said + \"program\");\n"
	});
	const { input, output } = await openTerminal(workbench);

	// (read before the program writes it too, so what's read after isn't what was read before)
	await input.pressSequentially("echo shell > /tmp/both.txt && cat /tmp/both.txt && node both.mjs && paste -sd- /tmp/both.txt\n");
	await expect(output).toContainText("read shell", { "timeout": 60_000 });
	await expect(output).toContainText("shell-program", { "timeout": 15_000 });
});

test("a program's git is the terminal's: what it starts makes a repository where it says", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("node remote.mjs\n");
	await expect(output).toContainText("remote at ref: refs/heads/main", { "timeout": 60_000 });
});

test("a command a program starts in a relative folder runs there, from the program's own", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("node places.mjs\n");
	await expect(output).toContainText("ran in /workspace/greets", { "timeout": 60_000 });
});

test("a program's child started without waiting is given what the program writes it, and says what it printed and how it exited", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("node piped.mjs\n");
	await expect(output).toContainText("cat said piped, 0", { "timeout": 60_000 });
});

test("a program's ticks run before the promise jobs its timer and immediate queued, as Node runs them", async ({ page }) => {
	const workbench = await openEditor(page, FILES);
	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("node ticks.mjs\n");
	await expect(output).toContainText("in order: tick job tick job", { "timeout": 60_000 });
});
