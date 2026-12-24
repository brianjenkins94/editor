/**
 * What a preview's page ran, kept in git (workbench/dev-server.ts): its dev server's run, kept as the server stops, with
 * the statements its page ran in .silo/evidence and their counts on this machine. What else a page observed (values,
 * branches) is F-41's `preview` question, not kept yet.
 *
 *   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/preview-evidence.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { linesAt, sharedSession } from "../architecture-harness";

const session = sharedSession("preview-evidence");
const { ask } = session;

test("what a preview ran is kept too: what its page ran on this machine and in git, under the dev server's run, as the server stops", async () => {
	await ask("files.write", { "path": "evpreview/index.html", "content": "<!doctype html><html><head><title>evpreview</title></head><body><button>not yet</button><script src=\"/one.js\"></script><script src=\"/two.js\"></script><script type=\"module\" src=\"/src/main.ts\"></script></body></html>\n" });
	// (plain JavaScript: a module, counted too, and two classic scripts, which share the page's scope, as they're written)
	await ask("files.write", { "path": "evpreview/src/said.js", "content": "export function said(count) {\n\treturn count > 1 ? \"many\" : \"once\";\n}\n" });
	await ask("files.write", { "path": "evpreview/one.js", "content": "const first = \"one\";\n" });
	await ask("files.write", { "path": "evpreview/two.js", "content": "document.title = first + \" two\";\n" });
	await ask("files.write", { "path": "evpreview/src/main.ts", "content": "import { said } from \"./said.js\";\n\nvoid fetch(\"https://outside.example/a?token=s3cret\").catch(() => undefined);\n\nconst hooks: { onClick?: () => void } = { \"onClick\": () => undefined };\nconst button = document.querySelector(\"button\")!;\nlet count = 0;\n\nbutton.textContent = \"ready\";\nbutton.addEventListener(\"click\", () => {\n\tcount += 1;\n\thooks.onClick?.();\n\tbutton.textContent = said(count);\n});\n" });
	// (a call outside, which the policy denies, so it goes nowhere)
	await ask("files.write", {
		"path": ".silo/policy.json",
		"content": JSON.stringify({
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
						{ "action_id": "deny" }
					]
				}
			]
		})
	});
	await session.terminal("cd evpreview && vite", { "fresh": true });

	// (its page, instrumented: its script ran, the handler with it)
	const button = async () => session.page.evaluate(() => [
		...document.querySelectorAll<HTMLIFrameElement>("app-window[data-preview-port] iframe")
	].map((frame) => frame.contentDocument?.querySelector("button")).find((each) => each?.textContent === "ready" || each?.textContent === "once" || each?.textContent === "many")?.textContent);

	await session.eventually("the app's page", async () => (await button()) === "ready" || undefined, 90_000);

	for (let clicks = 0; clicks < 3; clicks += 1) {
		await session.page.evaluate(() => {
			[
				...document.querySelectorAll<HTMLIFrameElement>("app-window[data-preview-port] iframe")
			].map((frame) => frame.contentDocument?.querySelector("button")).find((each) => each !== null && each !== undefined && each.textContent !== "not yet")?.click();
		});
	}

	assert.equal(await button(), "many");
	assert.ok(await session.page.evaluate(() => [
		...document.querySelectorAll<HTMLIFrameElement>("app-window[data-preview-port] iframe")
	].some((frame) => frame.contentDocument?.title === "one two")), "the classic scripts ran, in one scope");

	const server = (await ask("runs.list")).find(({ cwd, state }) => cwd.endsWith("/evpreview") && state === "running");

	assert.ok(server !== undefined, "the dev server's run");

	// (what the page counted, said if nothing's kept)
	const counted = await session.page.evaluate(() => [
		...document.querySelectorAll<HTMLIFrameElement>("app-window[data-preview-port] iframe")
	].map((frame) => (frame.contentWindow as unknown as { "__evidence"?: { "evidence"?: () => { "file": string; "statements": unknown[] }[] } } | null)?.__evidence?.evidence?.()?.map(({ file, statements }) => ({ "file": file, "statements": statements.length }))));

	await ask("runs.stop", { "id": server.id });

	// (its realms asked what they ran before its window closes, and the run kept as it ends)
	const observations = await session.eventually("the preview's evidence", async () => {
		const lines = await linesAt(session, ".silo/local/evidence/**/evpreview/src/main.ts.jsonl");

		return lines.length === 0
			? undefined
			: lines;
	}, 60_000).catch(async (error: unknown) => {
		const after = (await ask("runs.list")).find(({ id }) => id === server.id);
		const envelopes = (await linesAt(session, ".silo/local/raw/*.jsonl")).filter((envelope) => JSON.stringify(envelope).includes("evpreview"));

		throw new Error(`${(error as Error).message}: the page counted ${JSON.stringify(counted)}; its server's run, after: ${JSON.stringify(after)}; its envelopes: ${JSON.stringify(envelopes)}; evidence kept: ${JSON.stringify((await ask("files.glob", { "pattern": ".silo/local/evidence/**" })).files)}`, { "cause": error });
	});

	assert.ok(observations.some(({ kind, w }) => kind === "reached" && w >= 1), JSON.stringify(observations));

	const run = await session.eventually("the preview's run", async () => (await linesAt(session, ".silo/local/raw/*.jsonl")).find((envelope) => envelope.title === "vite evpreview/index.html"), 30_000);

	assert.deepEqual([
		run.environment.runtime,
		run.exit,
		Object.keys(run.files).includes("evpreview/src/main.ts")
	], ["preview", 0, true], JSON.stringify(run));

	// (what its call did, by the policy that denied it, its address without its query)
	assert.deepEqual(run.effects, [
		{
			"capability": "net",
			"resource": "https://outside.example/a",
			"how": "denied",
			"calls": 1,
			"decided": "policy"
		}
	]);

	// (a page's plain JavaScript as its modules, and nothing of what Vite serves beside them)
	const plain = await session.eventually("its JavaScript's evidence", async () => {
		const { files } = await ask("files.glob", { "pattern": ".silo/local/evidence/**/evpreview/**/*.js.jsonl" });

		return files.length > 0
			? files
			: undefined;
	}, 60_000);

	assert.deepEqual(plain.map((file) => file.slice(file.indexOf("evpreview/"))), ["evpreview/src/said.js.jsonl"]);
	assert.ok((await linesAt(session, plain[0])).some(({ kind, w }) => kind === "reached" && w >= 1), "what the page ran of its plain JavaScript");
	await ask("files.delete", { "path": "evpreview" });
	await ask("files.delete", { "path": ".silo/policy.json" });
});
