/**
 * What a preview's page ran, kept in git (workbench/dev-server.ts): its dev server's run, kept as the server stops, with
 * the statements its page ran in .silo/evidence and their counts on this machine. What else a page observed (values,
 * branches) is F-41's `preview` question, not kept yet.
 *
 *   node --test --test-global-setup=test/architecture-harness.mjs test/agent-tools/preview-evidence.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { sharedSession } from "../architecture-harness.mjs";

const session = sharedSession("preview-evidence");
const { ask } = session;

test("what a preview ran is kept too: what its page ran on this machine and in git, under the dev server's run, as the server stops", async () => {
	await ask("files.write", { "path": "evpreview/index.html", "content": "<!doctype html><html><head><title>evpreview</title></head><body><button>not yet</button><script type=\"module\" src=\"/src/main.ts\"></script></body></html>\n" });
	await ask("files.write", { "path": "evpreview/src/main.ts", "content": "const hooks: { onClick?: () => void } = { \"onClick\": () => undefined };\nconst button = document.querySelector(\"button\")!;\nlet count = 0;\n\nbutton.textContent = \"ready\";\nbutton.addEventListener(\"click\", () => {\n\tcount += 1;\n\thooks.onClick?.();\n\tbutton.textContent = count > 1 ? \"many\" : \"once\";\n});\n" });
	await session.terminal("cd evpreview && vite", { "fresh": true });

	// (its page, instrumented: its script ran, the handler with it)
	const button = async () => session.page.evaluate(() => [
		...document.querySelectorAll("app-window[data-preview-port] iframe")
	].map((frame) => frame.contentDocument?.querySelector("button")).find((each) => each?.textContent === "ready" || each?.textContent === "once" || each?.textContent === "many")?.textContent);

	await session.eventually("the app's page", async () => (await button()) === "ready" || undefined, 90_000);

	for (let clicks = 0; clicks < 3; clicks += 1) {
		await session.page.evaluate(() => [
			...document.querySelectorAll("app-window[data-preview-port] iframe")
		].map((frame) => frame.contentDocument?.querySelector("button")).find((each) => each !== null && each !== undefined && each.textContent !== "not yet")?.click());
	}

	assert.equal(await button(), "many");

	const server = (await ask("runs.list")).find(({ cwd, state }) => cwd.endsWith("/evpreview") && state === "running");

	assert.ok(server !== undefined, "the dev server's run");

	// (what the page counted, said if nothing's kept)
	const counted = await session.page.evaluate(() => [
		...document.querySelectorAll("app-window[data-preview-port] iframe")
	].map((frame) => frame.contentWindow?.__evidence?.evidence?.()?.map(({ file, statements }) => ({ "file": file, "statements": statements.length }))));

	await ask("runs.stop", { "id": server.id });

	// (its realms asked what they ran before its window closes, and the run kept as it ends)
	const linesOf = async (file) => (await ask("files.read", { "path": file })).content.split("\n").map((line) => line.slice(line.indexOf("\t") + 1)).filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));
	const observations = await session.eventually("the preview's evidence", async () => {
		const [file] = (await ask("files.glob", { "pattern": ".silo/evidence/**/evpreview/src/main.ts.jsonl" })).files;

		// (the counts: this machine's, beside it under .silo/local, which isn't searched)
		return file === undefined
			? undefined
			: linesOf(file.replace(".silo/evidence/", ".silo/local/evidence/"));
	}, 60_000).catch(async (error) => {
		const after = (await ask("runs.list")).find(({ id }) => id === server.id);
		const envelopes = [];

		for (const file of (await ask("files.glob", { "pattern": ".silo/runs/*.jsonl" })).files) {
			envelopes.push(...(await ask("files.read", { "path": file })).content.split("\n").filter((line) => line.includes("evpreview")));
		}

		throw new Error(`${error.message}: the page counted ${JSON.stringify(counted)}; its server's run, after: ${JSON.stringify(after)}; its envelopes: ${JSON.stringify(envelopes)}; evidence kept: ${JSON.stringify((await ask("files.glob", { "pattern": ".silo/evidence/**" })).files)}`, { "cause": error });
	});

	assert.ok(observations.some(({ kind, w }) => kind === "reached" && w >= 1), JSON.stringify(observations));

	const kept = [];

	for (const file of (await ask("files.glob", { "pattern": ".silo/runs/*.jsonl" })).files) {
		kept.push(...await linesOf(file));
	}

	const run = kept.find((envelope) => envelope.title === "vite evpreview/index.html");

	assert.deepEqual([
		run?.environment.runtime,
		run?.exit,
		Object.keys(run?.files ?? {}).includes("evpreview/src/main.ts")
	], ["preview", 0, true], JSON.stringify(kept));

	const [committedFile] = (await ask("files.glob", { "pattern": ".silo/evidence/**/evpreview/src/main.ts.jsonl" })).files;
	const committed = await linesOf(committedFile);

	assert.ok(committed.some(({ kind, ran }) => kind === "reached" && ran === true), "committed: the statements its page ran");
	assert.ok(committed.every(({ lastAt, w }) => lastAt === undefined && w === undefined), "no counts or times in git");
	await ask("files.delete", { "path": "evpreview" });
});
