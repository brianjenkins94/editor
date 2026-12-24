/**
 * What a run observed: kept on this machine, and shared, reduced, by a commit of everything (util's silo/reduce).
 *
 *   node --import tsx --test --test-global-setup=test/architecture-harness.ts test/agent-tools/evidence-kept.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { linesAt, sharedSession } from "../architecture-harness";

const session = sharedSession("evidence-kept");
const { ask } = session;

test("what a run observed is kept on this machine, every count, and a commit of everything shares it as what was seen, of the code still there", async () => {
	await ask("files.write", { "path": "observed.mjs", "content": "function play(world, score) {\n\tworld.onWin?.();\n\n\treturn score > 10 ? \"won\" : \"lost\";\n}\n\nconst world = { \"onWin\": () => undefined };\n\nfunction wait(ms) {\n\tfor (let turn = 0; turn < ms; turn += 1) {\n\t\tMath.sqrt(turn);\n\t}\n}\n\nwait(20_000);\nconsole.log(play(world, 12), play(world, 3));\n" });

	// (as script_run runs it: Run File, by its path)
	const ran = await session.request("run.file", { "path": "observed.mjs" }, 120_000);

	assert.deepEqual([ran.exit, ran.output], [
		0,
		["won lost"]
	], JSON.stringify(ran));

	// (written as the run ends, before its evidence, which waits for BABLR's parse)
	const runs = await session.eventually("the run's envelope", async () => {
		const lines = (await linesAt(session, ".silo/local/raw/*.jsonl")).filter((run) => run.entry === "observed.mjs");

		return lines.length > 0
			? lines
			: undefined;
	}, 60_000);
	const [envelope] = runs;

	assert.deepEqual([
		envelope.type,
		envelope.entry,
		envelope.exit,
		envelope.environment.runtime
	], ["run", "observed.mjs", 0, "tsval"]);
	assert.match(envelope.files["observed.mjs"], /^[\da-f]{40}$/u);

	const counted = await session.eventually("the run's evidence", async () => {
		const lines = await linesAt(session, `.silo/local/evidence/${envelope.user}/**/observed.mjs.jsonl`);

		return lines.length > 0
			? lines
			: undefined;
	}, 60_000);

	assert.ok(counted.some(({ kind, seen, tags }) => kind === "value" && seen === 2 && tags?.string === 2), "play's result, a string both times it was reached");

	// (where its time went, by function, as ms of each second it was busy: shared/sampler.ts)
	const times = await linesAt(session, `.silo/local/times/${envelope.user}/**/observed.mjs.jsonl`);

	assert.ok(times.find((each) => each.function === "wait")?.readings[0] > 500, `most of it in wait: ${JSON.stringify(times)}`);

	const sharedOf = async () => (await linesAt(session, `.silo/evidence/${envelope.user}/**/*.jsonl`)).filter(({ file }) => file === "observed.mjs");

	assert.deepEqual(await sharedOf(), [], "nothing's shared until a commit");

	// (a statement taken out since it ran, whose evidence goes with it)
	await ask("files.edit", { "path": "observed.mjs", "old": "\tworld.onWin?.();\n\n", "new": "" });
	await session.request("git.commit", { "message": "Everything" }, 120_000);

	const shared = await sharedOf();
	const reached = shared.filter(({ spans }) => spans !== undefined).flatMap(({ spans }) => spans);

	assert.ok(reached.length > 0 && reached.length < counted.filter(({ kind }) => kind === "reached").length, `the statements that ran and are still there: ${JSON.stringify(shared)}`);
	assert.ok(shared.some(({ kind, tags, nullish }) => kind === "value" && tags?.join() === "string" && nullish === false), "play's result was a string, never nullish");
	assert.ok(shared.every(({ lastAt, w }) => lastAt === undefined && w === undefined), "no counts or times in git");
	assert.ok((await linesAt(session, ".silo/runs/*.jsonl")).some((run) => run.entry === "observed.mjs"), "and its run");
	await ask("files.delete", { "path": "observed.mjs" });
});
