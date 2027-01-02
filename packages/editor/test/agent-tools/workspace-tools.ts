/**
 * Agent workspace tools: the workspace's files read, written, edited, replaced across files, found, searched and
 * deleted (workspace-tools.ts); git's diff, log, show and blame (git-history.ts); and what a terminal printed
 * (`terminal.state`), as debug-mcp's tools ask them (app/tools/; page-tools.test.ts holds the tools to them).
 *
 *   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/workspace-tools.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { sharedSession } from "../architecture-harness";

const session = sharedSession("workspace-tools");
const { ask } = session;

test("files: written, read numbered, edited (by text, or by lines), replaced across files or not at all, found, searched (a glob, or a folder's) and deleted", async () => {
	assert.deepEqual(await ask("files.write", { "path": "tools/one.txt", "content": "alpha\nbeta\nalpha\n" }), { "path": "tools/one.txt", "created": true, "lines": 4 });
	await ask("files.write", { "path": "tools/two.txt", "content": "gamma\n" });

	const read = await ask("files.read", { "path": "/workspace/tools/one.txt", "offset": 2, "limit": 1 });

	assert.deepEqual([
		read.lines,
		read.from,
		read.to,
		read.content,
		read.dirty
	], [4, 2, 2, "2\tbeta", false]);
	await assert.rejects(ask("files.read", { "path": "../outside.txt" }), /outside the workspace/u);

	// One match, or say how many; `all` for every one.
	await assert.rejects(ask("files.edit", { "path": "tools/one.txt", "old": "alpha", "new": "ALPHA" }), /2 times/u);
	assert.equal((await ask("files.edit", { "path": "tools/one.txt", "old": "beta", "new": "BETA" })).replaced, 1);
	assert.equal((await ask("files.edit", {
		"path": "tools/one.txt",
		"old": "alpha",
		"new": "ALPHA",
		"all": true
	})).replaced, 2);

	// Two edits to a file at once, as an agent sends them, each made on the text the other left.
	await ask("files.write", { "path": "both.txt", "content": "one\ntwo\n" });
	await Promise.all([
		ask("files.edit", { "path": "both.txt", "old": "one", "new": "first one" }),
		ask("files.edit", { "path": "both.txt", "old": "two", "new": "second two" })
	]);
	assert.equal((await ask("files.read", { "path": "both.txt" })).content, "1\tfirst one\n2\tsecond two\n3\t");

	// Across files, all or nothing: a preview changes nothing; one edit that doesn't hold, and none is made.
	const edits = [
		{ "path": "tools/one.txt", "old": "BETA", "new": "beta" },
		{ "path": "tools/two.txt", "old": "gamma", "new": "GAMMA" }
	];
	const preview = await ask("files.replace", { "edits": edits, "preview": true });

	assert.equal(preview.replaced, 2);
	assert.match(preview.diff, /-gamma\n\+GAMMA/u);

	const why = await ask("files.replace", {
		"edits": [
			{ ...edits[0], "old": "BETTA" },
			edits[1],
			{ "path": "tools/two.txt", "old": "missing", "new": "x" }
		]
	}).then(() => "", String);

	assert.match(why, /nothing was changed: edit 1: [^;]*; edit 3: /u);
	assert.equal((await ask("files.read", { "path": "tools/two.txt" })).content, "1\tgamma\n2\t");

	// Then only what didn't hold is sent, put right or left out.
	assert.equal((await ask("files.replace", {
		"again": /again: "(r\d+)"/u.exec(why)[1],
		"edits": [
			{ ...edits[0], "edit": 1 },
			{ "edit": 3 }
		]
	})).replaced, 2);
	assert.deepEqual([(await ask("files.read", { "path": "tools/one.txt" })).content, (await ask("files.read", { "path": "tools/two.txt" })).content], ["1\tALPHA\n2\tbeta\n3\tALPHA\n4\t", "1\tGAMMA\n2\t"]);

	assert.deepEqual((await ask("files.glob", { "pattern": "tools/*.txt" })).files.toSorted(), ["tools/one.txt", "tools/two.txt"]);
	assert.deepEqual(await ask("files.grep", { "pattern": "^ALPHA$", "glob": "tools/**" }), {
		"matches": [
			{ "file": "tools/one.txt", "line": 1, "text": "ALPHA" },
			{ "file": "tools/one.txt", "line": 3, "text": "ALPHA" }
		],
		"total": 2
	});
	assert.equal((await ask("files.grep", { "pattern": "^ALPHA$", "glob": "tools" })).total, 2, "a folder's name: what's in it");

	// Whole lines by their numbers: what went said, its first and last.
	assert.deepEqual(await ask("files.edit", {
		"path": "tools/one.txt",
		"lines": [1, 2],
		"new": ""
	}), {
		"path": "tools/one.txt",
		"replaced": 1,
		"lines": 2,
		"first": "ALPHA",
		"last": "beta"
	});
	assert.equal((await ask("files.read", { "path": "tools/one.txt" })).content, "1\tALPHA\n2\t");
	await assert.rejects(ask("files.edit", {
		"path": "tools/one.txt",
		"lines": [1, 9],
		"new": ""
	}), /has 1 line, not 9/u);

	assert.deepEqual(await ask("files.delete", { "path": "tools" }), { "path": "tools", "folder": true });
	await assert.rejects(ask("files.read", { "path": "tools/one.txt" }), /doesn't exist/u);
	await assert.rejects(ask("files.delete", { "path": ".git" }), /git's own files/u);
});

test("code is edited by what it is: found however it's laid out, by its name, or beside it, and never left unable to parse", async () => {
	await ask("files.write", { "path": "coded/greet.ts", "content": "export function greet(name: string): string {\n\tconst options = { \"loud\": true };\n\n\treturn options.loud ? name.toUpperCase() : name;\n}\n\nexport const LIMIT = 3;\n" });

	const edit = async (change) => ask("files.edit", { "path": "coded/greet.ts", ...change });

	// (as an agent wrote it, whatever a save made of it)
	assert.equal((await edit({ "old": "const options = {\n\t\"loud\": true\n};", "new": "const options = { \"loud\": false };" })).replaced, 1);
	assert.match((await edit({ "in": "greet", "at": "after", "new": "export function part(): string { return \"bye\"; }" })).diff, /^\+export function part\(\)/mu);
	await edit({ "in": "LIMIT", "new": "" });

	const { content } = await ask("files.read", { "path": "coded/greet.ts" });

	assert.match(content, /"loud": false[\s\S]*function part\(\)/u);
	assert.doesNotMatch(content, /LIMIT/u);

	await assert.rejects(edit({ "old": "opt", "new": "x" }), /only as part of options/u);
	await assert.rejects(edit({ "old": "return name", "new": "x" }), /isn't in coded\/greet\.ts/u);
	await assert.rejects(edit({ "in": "greet", "new": "export function greet(( {}" }), /nothing was changed: coded\/greet\.ts wouldn't parse with it: line 1/u);
	await assert.rejects(ask("files.replace", {
		"edits": [
			{ "path": "coded/greet.ts", "in": "part", "new": "export function part() {" }
		]
	}), /nothing was changed: edit 1: coded\/greet\.ts wouldn't parse/u);
	assert.equal((await ask("files.read", { "path": "coded/greet.ts" })).content, content);
	await ask("files.delete", { "path": "coded" });
});

test("a package's source is found, searched and read when a glob names node_modules, and left out when none does", async () => {
	await ask("files.write", { "path": "node_modules/left/index.js", "content": "module.exports = \"left-over\";\n" });

	assert.deepEqual((await ask("files.glob", { "pattern": "node_modules/left/**" })).files, ["node_modules/left/index.js"]);
	assert.deepEqual((await ask("files.grep", { "pattern": "left-over", "glob": "node_modules/left" })).matches.map(({ file, line }) => [file, line]), [
		["node_modules/left/index.js", 1]
	]);
	assert.match((await ask("files.read", { "path": "node_modules/left/index.js" })).content, /left-over/u);
	assert.equal((await ask("files.grep", { "pattern": "left-over\";$" })).total, 0);
	await ask("files.delete", { "path": "node_modules/left" });
});

test("git: a diff of what changed, then the log, a file at a commit and who changed each line", async () => {
	await ask("files.write", { "path": "history.txt", "content": "first\n" });
	await session.request("git.commit", {
		"message": "history: first",
		"files": [
			{ "path": "history.txt" }
		]
	}, 60_000);
	await ask("files.write", { "path": "history.txt", "content": "first\nsecond\n" });

	assert.equal((await ask("git.diff", { "path": "history.txt" })).diff, "--- a/history.txt\n+++ b/history.txt\n@@ -1,1 +1,2 @@\n first\n+second\n");

	const [last] = (await ask("git.log", { "path": "history.txt", "limit": 5 })).commits;

	assert.equal(last.message, "history: first");
	assert.deepEqual(await ask("git.show", { "path": "history.txt", "rev": last.short }), {
		"path": "history.txt",
		"rev": last.short,
		"lines": 2,
		"content": "first\n"
	});

	const { runs } = await ask("git.blame", { "path": "history.txt" });

	assert.deepEqual(runs.map((run) => [run.from, run.to, run.commit]), [
		[1, 1, last.short],
		[2, 2, "working"]
	]);
});

test("a terminal's output, as it printed it", async () => {
	await session.terminal("echo said-by-the-terminal", { "fresh": true });

	const terminals = await session.eventually("the output", async () => {
		const state = await ask("terminal.state", { "lines": 20 });

		return state.some((each) => each.output.includes("said-by-the-terminal\n"))
			? state
			: undefined;
	}, 30_000);

	assert.ok(terminals.every((each) => typeof each.terminal === "number" && Array.isArray(each.runs)));
});

test("a line run in a terminal, as typing it there does: what it printed and how it exited, and the terminal kept for the next line", async () => {
	const said = await ask("terminal.run", { "line": "export WHO=agent && echo said-by-an-$WHO" });

	assert.deepEqual([said.exitCode, said.output], [0, "said-by-an-agent"]);
	assert.deepEqual(await ask("terminal.run", { "line": "echo $WHO && false", "terminal": said.terminal }), {
		"terminal": said.terminal,
		"exitCode": 1,
		"output": "agent"
	});
});

test("a line that starts a server answers once it serves, and leaves it running", async () => {
	await ask("files.write", {
		"path": "serve.mjs",
		"content": "import { createServer } from \"node:http\";\n\ncreateServer((request, response) => { response.statusCode = request.url === \"/here\" ? 200 : 404; response.end(request.method + \" \" + request.url + \"\\n\"); }).listen(4326, () => console.log(\"listening\"));\n"
	});

	const { output, serving } = await ask("terminal.run", { "line": "node serve.mjs" });

	assert.match(output, /listening/u);
	assert.equal(serving.port, 4326);
	assert.equal((await ask("runs.list")).find((run) => run.id === serving.run).state, "running");

	// And curl asks it, as it would one on a machine: what it answers, its status, and an exit code that says it failed.
	const curl = async (rest) => {
		const { "output": said, exitCode } = await ask("terminal.run", { "line": `curl ${rest}` });

		return [
			exitCode,
			said.trimEnd()
		];
	};

	assert.deepEqual(await curl("-s localhost:4326/here"), [0, "GET /here"]);
	assert.deepEqual(await curl("-sX POST -d a=1 localhost:4326/here | tr A-Z a-z"), [0, "post /here"]);
	assert.deepEqual(await curl("-s -o /dev/null -w '%{http_code}\\n' localhost:4326/gone"), [0, "404"]);
	assert.deepEqual(await curl("-fsS localhost:4326/gone"), [22, "curl: (22) The requested URL returned error: 404"]);
	assert.equal(await ask("runs.stop", { "id": serving.run }), true);
});

test("a server started with & lets the line go on: its log is read while it runs, kill stops it, and tail -f follows a file until it's stopped", async () => {
	await ask("files.write", { "path": "beside.mjs", "content": "import { createServer } from \"node:http\";\n\ncreateServer((request, response) => { console.log(request.url); response.end(\"hello\\n\"); }).listen(4327, () => console.log(\"listening\"));\n" });

	const started = await ask("terminal.run", { "line": "node beside.mjs > beside.log 2>&1 & until curl -s localhost:4327/up; do sleep 0.5; done; cat beside.log" });

	assert.equal(started.exitCode, 0, JSON.stringify(started));
	assert.match(started.output, /hello\nlistening\n\/up\n\[1\] \d+$/u);

	const line = async (text) => ask("terminal.run", { "line": text, "terminal": started.terminal });

	assert.match((await line("ps; jobs")).output, /node beside\.mjs[\s\S]*\[1\] {2}\d+ Running/u);
	assert.equal((await line("(sleep 1; echo later >> beside.log) & timeout 3 tail -n1 -f beside.log")).output.replace(/\n*\[2\] \d+$/u, ""), "/up\nlater");

	// And what a program printed before timeout stopped it goes on down its pipe.
	assert.equal((await line("timeout 5 node -e 'console.log(\"up\"); setInterval(() => {}, 100)' | tr a-z A-Z")).output, "UP");
	assert.match((await line("kill %1; wait %1; echo $?; jobs")).output, /^143\n\[1\] {2}\d+ Terminated/u);
	assert.equal((await ask("runs.list")).some(({ title, state }) => title === "node beside.mjs" && state === "running"), false);
});

test("node runs CommonJS: code given to -e, which finds what it requires from the folder it's run in, and a file", async () => {
	const line = async (text) => (await ask("terminal.run", { "line": text })).output.trimEnd();

	await ask("files.write", { "path": "common/two.js", "content": "exports.two = 2;\n" });
	await ask("files.write", { "path": "common/main.js", "content": "const { two } = require(\"./two\");\n\nconsole.log(two, require.main === module, require(\"node:path\").basename(__dirname));\n" });
	assert.equal(await line("cd common && node -e 'const fs = require(\"fs\"); console.log(require(\"./two\").two, fs.existsSync(\"main.js\"))'"), "2 true");
	assert.equal(await line("node common/main.js"), "2 true common");
});

test("a request nothing awaits keeps its run going until it's answered, as Node's does", async () => {
	await ask("files.write", { "path": "answers.mjs", "content": "import { createServer } from \"node:http\";\n\ncreateServer((request, response) => { setTimeout(() => response.end(\"slow\"), 500); }).listen(4328);\n" });

	const { serving } = await ask("terminal.run", { "line": "node answers.mjs" });

	assert.equal((await ask("terminal.run", { "line": "node -e 'fetch(\"http://localhost:4328\").then((answer) => answer.text()).then((text) => { console.log(text); })'" })).output, "slow\n");
	assert.equal(await ask("runs.stop", { "id": serving.run }), true);
});

test("the terminal's git shows a commit and what it changed, by any name git gives it, and node takes an ES module given to -e", async () => {
	const line = async (text) => ask("terminal.run", { "line": text });

	await ask("files.write", { "path": "shown.txt", "content": "one\n" });
	assert.equal((await line("git add shown.txt && git commit -m 'shown: first'")).exitCode, 0);
	await ask("files.write", { "path": "shown.txt", "content": "one\ntwo\n" });
	assert.equal((await line("git add shown.txt && git commit -m 'shown: second'")).exitCode, 0);

	assert.match((await line("git show")).output, /^commit [\da-f]{40}\nAuthor: .*\nDate: .*\n\n {4}shown: second\n\ndiff --git a\/shown\.txt b\/shown\.txt\n[\s\S]*\n\+two/u);
	// (as git apply takes a file that's made)
	assert.match((await line("git show HEAD~1")).output, /\ndiff --git a\/shown\.txt b\/shown\.txt\nnew file mode 100644\n--- \/dev\/null\n/u);
	assert.match((await line("git show --stat HEAD")).output, / shown\.txt \| 1 \+\n 1 file changed, 1 insertions\(\+\), 0 deletions\(-\)$/u);
	assert.match((await line("git show --name-only HEAD~1")).output, /shown: first\n\nshown\.txt$/u);
	assert.match((await line("git log -1 --oneline --stat HEAD~1")).output, /^[\da-f]{7} shown: first\n shown\.txt \| 1 \+/u);
	assert.match((await line("git log --oneline shown.txt")).output, /shown: second\n[\da-f]{7} shown: first$/u);
	assert.match((await line("git log nowhere")).output, /unknown revision or path/u);
	assert.match((await line("git branch -a")).output, /^\* /u);
	assert.equal((await line("node --input-type=module -e 'import { sep } from \"node:path\"; console.log(await sep)'")).output, "/\n");
});
