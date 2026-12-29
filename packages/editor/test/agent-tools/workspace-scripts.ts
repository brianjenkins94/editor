/**
 * A script over the workspace, as script_run runs it (`run.file`, run/index.ts): Run File's run of a file the agent wrote,
 * its reads allowed, what it printed and how it ended said back, and a call the policy hasn't decided asked about.
 *
 *   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/workspace-scripts.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { sharedSession } from "../architecture-harness";

const session = sharedSession("workspace-scripts");
const { ask } = session;

test("a script over the workspace, an agent's: a count across files, what it printed and its exit; a write asked about, and a run past its time still running", async () => {
	await ask("files.write", { "path": "scripted/a.json", "content": "{ \"n\": 2 }\n" });
	await ask("files.write", { "path": "scripted/b.json", "content": "{ \"n\": 3 }\n" });

	const run = async (code: string, timeoutMs?: number) => {
		await ask("files.write", { "path": "scripted/script.mjs", "content": code });

		return session.request("run.file", {
			"path": "scripted/script.mjs",
			...timeoutMs === undefined
				? {}
				: { "timeoutMs": timeoutMs }
		}, 120_000);
	};

	/** A run waiting or going on, stopped as runs_stop stops it. */
	async function stopRun(title) {
		const found = (await ask("runs.list", {})).find((each) => each.title === title && each.state === "running");

		assert.ok(found !== undefined, `${title} is running`);
		assert.equal(await ask("runs.stop", { "id": found.id }), true);
	}

	const counted = await run("import { readdirSync, readFileSync } from \"node:fs\";\n\nconst files = readdirSync(\"/workspace/scripted\").filter((file) => file.endsWith(\".json\")).toSorted();\nlet total = 0;\n\nfor (const file of files) {\n\ttotal += JSON.parse(readFileSync(\"/workspace/scripted/\" + file, \"utf8\")).n;\n}\n\nconsole.log(\"files\", files.length);\nconsole.log(\"total\", total);\n");

	assert.deepEqual([counted.output, counted.exit], [
		["files 2", "total 5"],
		0
	], JSON.stringify(counted));

	const wrote = await run("import { writeFileSync } from \"node:fs\";\n\nwriteFileSync(\"/workspace/scripted/c.json\", \"{}\");\n");

	assert.deepEqual([wrote.asking?.capability, wrote.asking?.line], ["fs:write", 3], JSON.stringify(wrote));
	await stopRun("Run File scripted/script.mjs");

	const failed = await run("throw new Error(\"Not this.\");\n");

	assert.equal(failed.exit, 1, JSON.stringify(failed));
	assert.match(failed.output.join("\n"), /Not this\./u);

	const running = await run("(function again() {\n\tsetTimeout(again, 1000);\n})();\n", 1000);

	assert.match(running.running ?? "", /still running after 1000 ms/u, JSON.stringify(running));
	await stopRun("Run File scripted/script.mjs");
	await ask("files.delete", { "path": "scripted" });
});

test("what a program is given reaches it as it's written, though VS Code would put a variable of its own in it, or run a command", async () => {
	await ask("files.write", { "path": "scripted/given.mjs", "content": "console.log(process.argv.slice(2).join(\"|\"), process.env.GIVEN);\n" });

	const { exitCode, output } = await session.request("terminal.run", {
		// eslint-disable-next-line no-template-curly-in-string -- VS Code's variable, which it does or doesn't put in
		"line": "GIVEN='${workspaceFolder}' node scripted/given.mjs '${command:workbench.action.files.newUntitledFile}' '${file}'"
	}, 60_000);

	assert.equal(exitCode, 0, output);
	assert.match(output, /\$\{command:workbench\.action\.files\.newUntitledFile\}\|\$\{file\} \$\{workspaceFolder\}/u);
	await ask("files.delete", { "path": "scripted" });
});
