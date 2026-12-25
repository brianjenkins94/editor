/**
 * Two tabs of one workspace, each with a copy of it (F-99).
 *
 *   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/two-tabs.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { linesAt, sharedSession } from "../architecture-harness";

const session = sharedSession("two-tabs");

test("two tabs that each keep a run keep both, and what each ran", async () => {
	await session.ask("files.write", { "path": "shared.mjs", "content": "export function shout(text) {\n\treturn text.toUpperCase();\n}\n\nconsole.log(shout(\"hi\"));\n" });
	await session.ask("files.write", { "path": "other.mjs", "content": "import { shout } from \"./shared.mjs\";\n\nconsole.log(shout(\"again\"));\n" });
	// (saved, for the other tab to open with)
	await session.page.waitForTimeout(1500);

	const second = await session.page.context().newPage();

	try {
		await second.goto(session.page.url());

		const inSecond = {
			"request": async (subject, data, timeoutMs) => {
				for (;;) {
					const frame = second.frames().find((each) => each.url().includes("/__vscode__/host.html"));
					const answer = await frame?.evaluate(async ([asked, given, ms]) => globalThis.__architecture?.request(asked, given, ms), [subject, data, timeoutMs]).catch((error: unknown) => (/no-responder|context was destroyed/u.test(String(error)) ? undefined : Promise.reject(error)));

					if (answer !== undefined) {
						return answer;
					}

					await second.waitForTimeout(500);
				}
			}
		};
		const kept = async (tab, entry) => session.eventually(`${entry}'s run and evidence`, async () => {
			const [run] = (await linesAt(tab, ".silo/local/raw/*.jsonl")).filter((each) => each.entry === entry);

			return run !== undefined && (await linesAt(tab, `.silo/local/evidence/**/${entry}.jsonl`)).length > 0
				? run
				: undefined;
		}, 90_000);

		// (the second tab open before the first runs anything, so its copy hasn't the first's run)
		await inSecond.request("files.read", { "path": "shared.mjs" }, 30_000);
		assert.equal((await session.request("run.file", { "path": "shared.mjs" }, 120_000)).exit, 0);
		await kept(session, "shared.mjs");
		assert.equal((await inSecond.request("run.file", { "path": "other.mjs" }, 120_000)).exit, 0);
		await kept(inSecond, "other.mjs");

		assert.deepEqual((await linesAt(inSecond, ".silo/local/raw/*.jsonl")).map((run) => run.entry).filter((entry) => /^(?:shared|other)\.mjs$/u.test(entry)), ["shared.mjs", "other.mjs"]);

		// (both ran shout's file: its statements were reached by both)
		const reached = (await linesAt(inSecond, ".silo/local/evidence/**/shared.mjs.jsonl")).filter(({ kind }) => kind === "reached");

		assert.ok(reached.some(({ by }) => by.length === 2), JSON.stringify(reached));
	} finally {
		await second.close();
	}
});
