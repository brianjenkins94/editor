/**
 * silo's node:test reporter (src/reporter.mjs) keeps each test file's run as a run entry: in a repository with a
 * `.silo`, a file run with it leaves a line in `.silo/runs/<user>.jsonl` with its tests, each known by its file and titles
 * (`<file>#<titles>`), and how each came out — what a test's history is read from. Without a `.silo`, nothing.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as path from "node:path";
import { test } from "node:test";
import * as fs from "@brianjenkins94/util/fs";
import { parseRuns } from "@brianjenkins94/util/silo/evidence";

const REPORTER = path.join(import.meta.dirname, "..", "src", "reporter.mjs");

const SPEC = [
	"import assert from \"node:assert/strict\";",
	"import { describe, test } from \"node:test\";",
	"",
	"test(\"adds\", () => { assert.equal(1 + 1, 2); });",
	"describe(\"a suite\", () => { test(\"fails\", () => { assert.equal(1, 2); }); });",
	""
].join("\n");

async function repository(silo: boolean): Promise<string> {
	const repo = await fs.mkdtemp(path.join(fs.tmpdir(), "silo-reporter-"));

	execFileSync("git", ["init", "-q"], { "cwd": repo });
	execFileSync("git", ["config", "user.email", "ada@example.com"], { "cwd": repo });
	execFileSync("git", ["config", "user.name", "Ada"], { "cwd": repo });
	fs.mkdirSync(path.join(repo, "test"), { "recursive": true });
	fs.writeFileSync(path.join(repo, "test", "sum.test.mjs"), SPEC);
	fs.writeFileSync(path.join(repo, "test", "broken.test.mjs"), "import { test } from \"node:test\";\n\ntest(\"never runs\", () => {});\n});\n");

	if (silo) {
		fs.mkdirSync(path.join(repo, ".silo"));
	}

	execFileSync("git", ["add", "."], { "cwd": repo });
	execFileSync("git", ["commit", "-q", "-m", "first"], { "cwd": repo });

	return repo;
}

function runWith(repo: string, file = "test/sum.test.mjs"): void {
	// (not as this test's child: with NODE_TEST_CONTEXT, node:test reports to its parent, not through a reporter)
	const { "NODE_TEST_CONTEXT": _child, ...env } = process.env;

	spawnSync(process.execPath, [
		"--test",
		`--test-reporter=${REPORTER}`,
		"--test-reporter-destination=stdout",
		file
	], {
		"cwd": repo,
		"env": { ...env, "SILO_ROOT": repo },
		"encoding": "utf8"
	});
}

test("a test file run with it leaves a run entry: its tests by file and titles, how each came out, on what commit", async () => {
	const repo = await repository(true);

	runWith(repo);

	const runs = parseRuns(fs.readFileSync(path.join(repo, ".silo", "runs", "ada.jsonl")));
	const [run] = runs;

	assert.equal(runs.length, 1);
	assert.deepEqual([
		run?.entry,
		run?.exit,
		run?.user,
		run?.environment.runtime,
		run?.commit
	], [
		"test/sum.test.mjs",
		1,
		"ada",
		"node",
		execFileSync("git", ["rev-parse", "HEAD"], { "cwd": repo, "encoding": "utf8" }).trim()
	]);
	assert.deepEqual(run?.tests?.map(({ id, outcome }) => [id, outcome]), [
		["test/sum.test.mjs#adds", "pass"],
		["test/sum.test.mjs#a suite › fails", "fail"]
	]);
	assert.deepEqual(Object.keys(run?.files ?? {}), ["test/sum.test.mjs"]);

	runWith(repo);
	assert.equal(parseRuns(fs.readFileSync(path.join(repo, ".silo", "runs", "ada.jsonl"))).length, 2, "each run adds its own");
});

test("a file that fails as a whole, not loading, is the file itself failing: its id the file's, no titles", async () => {
	const repo = await repository(true);

	runWith(repo, "test/broken.test.mjs");

	const [run] = parseRuns(fs.readFileSync(path.join(repo, ".silo", "runs", "ada.jsonl")));

	assert.deepEqual([
		run?.entry,
		run?.exit,
		run?.tests?.map(({ id, outcome }) => [id, outcome])
	], [
		"test/broken.test.mjs",
		1,
		[
			["test/broken.test.mjs#", "fail"]
		]
	]);
});

test("a repository with no .silo keeps nothing", async () => {
	const repo = await repository(false);

	runWith(repo);
	assert.equal(fs.existsSync(path.join(repo, ".silo")), false);
});
