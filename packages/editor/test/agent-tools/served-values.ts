// What a page saw and ran, where a program serves it with the real Vite, as a repository's own dev script does (F-235).
//
//   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/served-values.ts
import assert from "node:assert/strict";
import { test } from "node:test";

import { linesAt, runsKept, sharedSession } from "../architecture-harness";

const session = sharedSession("served-values");
const { ask } = session;

const MAIN = `import { said } from "./said";

const button = document.querySelector("button");
let count: number = 0;

button.addEventListener("click", () => {
	count += 1;
	button.textContent = said(count);
});
button.textContent = "ready";
`;

test("a page a program serves with Vite shows its values as it's used, an edit's too, and a breakpoint's, and what it ran is kept as the program's stopped", { "timeout": 240_000 }, async () => {
	const workbench = session.workbench();
	const beside = (text: RegExp) => workbench.locator(".pane-item", { "hasText": text }).first();
	const button = session.page.locator("app-window[data-preview-port] iframe").first().contentFrame().locator("button");
	const write = async (path: string, content: string) => ask("files.write", { "path": `counter/${path}`, "content": content });

	await write("package.json", JSON.stringify({
		"type": "module",
		"scripts": { "dev": "node dev.mjs" },
		"dependencies": { "vite": "^8" }
	}));
	// (nothing waits on it, as Vite's own command line doesn't, and its config is bundled and imported from where Vite puts it)
	await write("dev.mjs", "import { createServer } from \"vite\";\n\nvoid createServer().then(async (server) => server.listen());\n");
	await write("vite.config.ts", "import { defineConfig } from \"vite\";\n\nexport default defineConfig({ \"server\": { \"port\": 4327 as number } });\n");

	await write("index.html", "<!doctype html><title>Counter</title><button>not yet</button><script type=module src=/main.ts></script>");
	await write("said.ts", "export function said(times: number): string {\n\treturn times > 1 ? \"many\" : \"once\";\n}\n");
	await write("main.ts", MAIN);
	// (Vite's cache)
	await ask("files.write", {
		"path": ".silo/policy.json",
		"content": JSON.stringify({
			"version": 1,
			"rules": [
				{
					"when": {
						"logicalType_id": "all",
						"predicates": [
							{ "target_id": "capability", "operator_id": "is", "argument": "fs:write" }
						]
					},
					"then": [
						{ "action_id": "allow" }
					]
				}
			]
		})
	});
	await session.terminal("cd counter && npm run dev", { "fresh": true });
	await button.getByText("ready").waitFor({ "timeout": 120_000 });
	await session.open("counter/main.ts");

	await beside(/count =\s*0/u).waitFor({ "timeout": 30_000 });
	await button.dispatchEvent("click");
	await button.getByText("once").waitFor();
	await beside(/count =\s*1/u).waitFor({ "timeout": 10_000 });

	// (the edit's own, once the page has it)
	await write("main.ts", MAIN.replace("= 0", "= 40"));
	await beside(/count =\s*40/u).waitFor({ "timeout": 60_000 });
	await button.dispatchEvent("click");
	await beside(/count =\s*41/u).waitFor({ "timeout": 10_000 });

	// (a breakpoint set as it's open starts its page over, and keeps what was in scope each time its line runs: F-60)
	await ask("debug.breakpoints", { "program": "counter/main.ts", "lines": [8] });
	await button.getByText("ready").waitFor();
	await button.dispatchEvent("click");
	await beside(/during =\s*click/u).waitFor({ "timeout": 10_000 });

	const server = (await ask("runs.list")).find(({ cwd, state }) => cwd.endsWith("/counter") && state === "running");

	await ask("runs.stop", { "id": server.id });

	const reached = await session.eventually("what the page ran", async () => {
		const lines = await linesAt(session, ".silo/local/evidence/**/counter/said.ts.jsonl");

		return lines.length === 0
			? undefined
			: lines;
	}, 60_000);

	assert.ok(reached.some(({ kind }) => kind === "reached"), JSON.stringify(reached));

	const run = (await runsKept(session)).find(({ entry }) => entry === "counter/dev.mjs");

	assert.equal(run.stopped, true);
	assert.ok("counter/main.ts" in run.files, JSON.stringify(run.files));
});

test("a package's build script, `vite build`, is its own Vite's, with its options and its exit code", { "timeout": 240_000 }, async () => {
	await ask("files.write", {
		"path": "counter/package.json",
		"content": JSON.stringify({
			"type": "module",
			"scripts": { "build": "vite build" },
			"dependencies": { "vite": "^8" }
		})
	});

	const line = async (text: string) => session.request("terminal.run", { "line": text }, 120_000);
	const built = await line("cd counter && npm run build -- --outDir out");

	assert.equal(built.exitCode, 0, built.output);
	assert.match((await line("cat counter/out/index.html")).output, /src="\/assets\/index-/u);

	await ask("files.write", { "path": "counter/said.ts", "content": "export function said( {\n" });

	const failed = await line("cd counter && npm run build");

	assert.notEqual(failed.exitCode, 0, failed.output);
});
