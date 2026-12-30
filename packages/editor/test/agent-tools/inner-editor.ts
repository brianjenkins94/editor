// An editor in the editor's preview window, as its own `npm run dev` there opens one, seen by an agent as the outer one is:
// a tab of its own, with its logs, its spans and its tools (F-223).
//
//   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/inner-editor.ts
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { until } from "@brianjenkins94/util/until";

import { createDebugMcp } from "../../../debug-mcp/src/server";
import { connectTestClient } from "../../../debug-mcp/src/testing";
import { installPageTap, PAGE_TAP, PREVIEW_WINDOW } from "../../shared/page-tap";
import { startSession } from "../architecture-harness";
import { openedEditor } from "../opened-editor";

let debugMcp;
let mcp;
let session;

before(async () => {
	debugMcp = createDebugMcp({ "port": 0, "cdp": false });
	mcp = await connectTestClient(debugMcp);
	session = await startSession({
		"debugMcp": "external",
		"debugMcpPort": await debugMcp.whenListening,
		// (as the service worker gives it a preview's pages; __name is what tsx compiles a function to use)
		"prepare": async (context) => {
			await context.addInitScript(`globalThis.__name ??= (named) => named; (${installPageTap.toString()})(${JSON.stringify(PAGE_TAP)}, ${JSON.stringify(PREVIEW_WINDOW)});`);
		}
	});
});

after(async () => {
	await mcp?.client.close();
	await session?.close("inner-editor");
	await debugMcp?.close();
});

const WINDOW = `${PREVIEW_WINDOW}5173~1`;

test("an editor in a preview window is a tab an agent reads and asks as it does the outer one, each its own", { "timeout": 180_000 }, async () => {
	const { opened, close } = await openedEditor(session.page, "?instance=inner", WINDOW);
	const inner = await until("the inner editor's tab", async () => (await debugMcp.tabs()).find((tab) => tab.preview === true), { "timeoutMs": 90_000 });

	assert.equal(inner.scope, WINDOW);
	assert.match(inner.url, /\?instance=inner$/u);

	const ask = async (name: string, args: object) => {
		const { value, isError } = await mcp.call(name, args);

		assert.notEqual(isError, true, `${name}: ${JSON.stringify(value)}`);

		return value;
	};

	// Its tools work in it, and one that names no tab still goes to the outer.
	await until("the inner editor's tools", async () => (await mcp.call("files_write", { "tab": inner.tab, "path": "which.txt", "content": "the inner one's\n" })).isError !== true, { "timeoutMs": 60_000 });
	await ask("files_write", { "path": "which.txt", "content": "the outer one's\n" });
	assert.match(JSON.stringify(await ask("files_read", { "tab": inner.tab, "path": "which.txt" })), /the inner one's/u);
	assert.match(JSON.stringify(await ask("files_read", { "path": "which.txt" })), /the outer one's/u);

	// Its logs and spans are its own contexts', from its start, the shell's and the workbench's among them, once each.
	const logs = await ask("logs_query", { "from": inner.tab, "limit": 5000 }) as { "source": string; "message": string }[];
	const spans = await ask("spans_query", { "from": inner.tab, "limit": 5000 }) as { "source": string; "name": string }[];

	for (const context of ["shell", "host", "workbench"]) {
		assert.ok(logs.some(({ source }) => source === `${WINDOW}/${context}`), `${context}'s logs`);
		assert.ok(spans.some(({ source }) => source === `${WINDOW}/${context}`), `${context}'s spans`);
	}

	// (its pages' own console lines are its window's, and what a page prints of a record isn't one)
	assert.deepEqual(logs.filter(({ source, message }) => source === WINDOW && /^\[(?:shell|host|workbench)\]/u.test(message)), []);

	// Nothing the declared architecture doesn't have, on either side.
	assert.deepEqual(await session.request("architecture.violations", {}, 60_000), []);
	assert.deepEqual(await opened.locator("body").evaluate(async () => (globalThis as unknown as { "__architecture": { "request": (name: string, args: object, timeoutMs: number) => Promise<unknown> } }).__architecture.request("architecture.violations", {}, 60_000)), []);

	// Gone, it's no tab, and its tools go with it.
	await close();
	await until("its tab to go", async () => ((await debugMcp.tabs()).some((tab) => tab.preview === true)
		? undefined
		: true), { "timeoutMs": 15_000 });
});
