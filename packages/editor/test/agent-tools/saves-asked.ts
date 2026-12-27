// What a save finds no test notices gone, asked of the agent (F-229): it hears of it with its next tool's answer, what it
// says is unneeded is a suggestion, what's untested is counted, and a question that doesn't matter any more is taken back.
//
//   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/saves-asked.ts
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { until } from "@brianjenkins94/util/until";

import { createDebugMcp } from "../../../debug-mcp/src/server";
import { connectTestClient } from "../../../debug-mcp/src/testing";
import { startSession } from "../architecture-harness";

// (as lint has it, so a save leaves it alone)
const FILES = {
	"asked/add.mjs": "export function add(one, other) {\n\tglobalThis.took = one;\n\n\treturn one + other;\n}\n",
	"asked/add.test.mjs": "import assert from \"node:assert\";\nimport { test } from \"node:test\";\nimport { add } from \"./add.mjs\";\n\ntest(\"adds\", () => { assert.equal(add(1, 2), 3); });\n"
};

let debugMcp;
let mcp;
let session;

before(async () => {
	debugMcp = createDebugMcp({ "port": 0, "cdp": false });

	const port = await debugMcp.whenListening;

	mcp = await connectTestClient(debugMcp);
	session = await startSession({ "debugMcp": "external", "debugMcpPort": port });
});

after(async () => {
	await mcp?.client.close();
	await session?.close("saves-asked");
	await debugMcp?.close();
});

const code = () => session.workbench().locator(".editor-instance .native-edit-context").first();
const asking = async () => (await debugMcp.asks.list()).find((each) => each.asks !== undefined)?.asks;

test("the agent is asked about what no test notices gone, and what it says is unneeded is suggested", async () => {
	const workbench = session.workbench();
	const suggestion = workbench.locator(".pane-item", { "hasText": "No test notices this gone" });

	for (const [path, content] of Object.entries(FILES)) {
		await session.request("files.write", { "path": path, "content": content }, 30_000);
	}

	assert.equal((await session.request("run.file", { "path": "asked/add.test.mjs" }, 60_000)).exit, 0);
	await session.open("asked/add.mjs");
	await code().press("ControlOrMeta+s");
	await until("it asks", asking, { "timeoutMs": 60_000 });

	// (told with whatever it calls next)
	const { content } = await mcp.client.callTool({ "name": "tabs_list", "arguments": {} });
	const { id, text, choices } = await asking();

	assert.match(content.at(-1).text, /Waiting for your answer.*asked\/add\.mjs:2: the statement can be taken out/u);
	assert.match(text, /1 test tried/u);
	assert.equal(await suggestion.count(), 0);
	assert.deepEqual(choices, ["unneeded", "untested"]);
	assert.notEqual((await mcp.call("jobs_answer", { "question": id, "answer": "unneeded", "why": "Nothing reads `globalThis.took`." })).isError, true);
	await suggestion.filter({ "hasText": "Your agent says it's unneeded: Nothing reads `globalThis.took`." }).waitFor({ "timeout": 30_000 });
	await session.page.locator("activity-line").getByText("1 for you").waitFor({ "timeout": 10_000 });

	// saved again as it is, what's found again has its answer already
	await code().press("End");
	await code().press("Space");
	await suggestion.waitFor({ "state": "detached", "timeout": 30_000 });
	await code().press("Backspace");
	await code().press("ControlOrMeta+s");
	await suggestion.filter({ "hasText": "Your agent says it's unneeded" }).waitFor({ "timeout": 60_000 });
	assert.equal(await asking(), undefined);
});

test("a question is taken back as its code changes, or its tab goes", async () => {
	await code().press("ControlOrMeta+Home");
	await code().press("End");
	await code().pressSequentially(" // two");
	await code().press("ControlOrMeta+s");
	await until("it asks", asking, { "timeoutMs": 60_000 });
	await code().pressSequentially(" three");
	await until("it doesn't", async () => (await asking() === undefined
		? true
		: undefined), { "timeoutMs": 10_000 });
	await code().press("ControlOrMeta+s");
	await until("it asks again", asking, { "timeoutMs": 60_000 });

	// what's only untested is counted, not suggested
	await mcp.call("jobs_answer", { "question": (await asking()).id, "answer": "untested" });
	await session.workbench().locator(".pane-item", { "hasText": "No test checks 1 place here." }).waitFor({ "timeout": 30_000 });
	assert.equal(await session.workbench().locator(".pane-item", { "hasText": "No test notices this gone" }).count(), 0);
	assert.equal(await session.page.locator("activity-line").getByText("for you").count(), 0);

	await code().pressSequentially(" four");
	await code().press("ControlOrMeta+s");
	await until("it asks once more", asking, { "timeoutMs": 60_000 });
	await session.page.goto("about:blank");
	await until("nobody's asked", async () => (await asking() === undefined
		? true
		: undefined), { "timeoutMs": 10_000 });
});
