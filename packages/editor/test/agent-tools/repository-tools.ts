/**
 * A repository's own agent tools (workbench/agent-tools/repository-tools.ts, F-139): found in tools/<family>/tools.ts as they're
 * saved, each call a run of its own, and one stepped through, stopped where the tool's code starts.
 *
 *   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/repository-tools.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { sharedSession } from "../architecture-harness";

const session = sharedSession("repository-tools");

function ask(name: string, args?: unknown) {
	return session.request(name, args, 120_000);
}

const TOOLS = `import { defineTool, ok } from "@brianjenkins94/util/mcp/tool";
import { z } from "zod";

export default [defineTool({
	"name": "shop_total",
	"config": {
		"description": "The total of a list of prices, with tax.",
		"inputSchema": { "prices": z.array(z.number()) }
	},
	"handler": async ({ prices }) => {
		const sum = prices.reduce((total, price) => total + price, 0);
		const tax = sum / 5;

		return ok({ "total": sum + tax });
	}
}), defineTool({
	"name": "shop_greet",
	"config": { "description": "A greeting.", "inputSchema": { "who": z.string() } },
	"handler": async ({ who }) => ok({ "hello": who })
})];
`;

const answered = (result) => JSON.parse(result.content[0].text);

test("a repository's tool is found as it's saved, runs as an agent calls it, and stops where its code starts to be stepped", async () => {
	await ask("files.write", { "path": "package.json", "content": JSON.stringify({
		"name": "shop",
		"type": "module",
		"dependencies": { "@brianjenkins94/util": "https://brianjenkins94.github.io/lib/util@latest.tgz", "ajv": "^8", "zod": "^4" }
	}, null, 2) + "\n" });
	await ask("files.write", { "path": "tools/shop/tools.ts", "content": TOOLS });

	const [tool, greet] = await session.eventually("the tool found", async () => {
		const tools = await ask("repository.tools");

		return tools.length > 0
			? tools
			: undefined;
	}, 120_000);

	assert.deepEqual([tool.name, tool.inputSchema.required, greet.name], ["shop_total", ["prices"], "shop_greet"]);

	// An agent's call doesn't stop at the person's breakpoints.
	await ask("debug.breakpoints", { "program": "tools/shop/tools.ts", "lines": [12] });
	assert.deepEqual(answered(await ask("repository.tool.call", { "name": "shop_total", "args": { "prices": [10, 5] } })), { "total": 18 });

	const stepping = ask("repository.tool.call", { "name": "shop_total", "args": { "prices": [1, 4] }, "step": true });
	const stopped = await session.eventually("the call stopped in the tool", async () => (await ask("debug.sessions")).find((each) => each.state === "stopped"));

	assert.equal(stopped.code.trim(), "const sum = prices.reduce((total, price) => total + price, 0);");
	assert.ok(stopped.locals.some(({ name }) => name === "prices"), JSON.stringify(stopped.locals));
	// One being stepped does stop at them.
	assert.equal((await ask("debug.step", { "action": "continue" })).line, 12);
	assert.equal((await ask("debug.step", { "action": "next" })).line, 14);
	assert.equal((await ask("debug.step", { "action": "next" })).state, "terminated");
	assert.deepEqual(answered(await stepping), { "total": 6 });

	// One whose handler is a single expression has no statement to stop at, and stops at that.
	const greeting = ask("repository.tool.call", { "name": "shop_greet", "args": { "who": "Ada" }, "step": true });
	const greeted = await session.eventually("the one-line tool stopped", async () => (await ask("debug.sessions")).find((each) => each.state === "stopped"));

	assert.equal(greeted.line, 19);
	assert.ok(greeted.locals.some(({ name, value }) => name === "who" && value === "\"Ada\""), JSON.stringify(greeted.locals));
	assert.equal((await ask("debug.step", { "action": "next" })).state, "terminated");
	assert.deepEqual(answered(await greeting), { "hello": "Ada" });

	const ending = ask("repository.tool.call", { "name": "shop_total", "args": { "prices": [1] }, "step": true });
	const refused = assert.rejects(ending, /stopped before it answered/u);

	await session.eventually("the next call stopped", async () => (await ask("debug.sessions")).find((each) => each.state === "stopped"));
	await ask("debug.stop");
	await refused;

	await ask("debug.breakpoints", { "program": "tools/shop/tools.ts", "lines": [] });
	await ask("files.delete", { "path": "tools" });
	await session.eventually("the tool gone with its file", async () => ((await ask("repository.tools")).length === 0
		? true
		: undefined));
});
