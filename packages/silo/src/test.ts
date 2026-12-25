import type { Logger } from "@brianjenkins94/util/logger";
import type { RunEnvelope } from "@brianjenkins94/util/silo/evidence";
import type { Reported } from "./reporter";
import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { filesOf } from "@brianjenkins94/backlog/git";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { log } from "@brianjenkins94/util/logger";
import { testId } from "@brianjenkins94/util/silo/evidence";
import { findRoot } from "@brianjenkins94/util/silo/paths";
import { profiled } from "./profile";
import { REPORTER } from "./reporter";
import { repoPath, runEntry } from "./runs";

export async function matched(globs: string, cwd: string, parent: Logger = log): Promise<string[]> {
	using span = parent.span("silo.test.matched", { "globs": globs });

	const files = new Set<string>();

	for (const glob of globs.split(",")) {
		for await (const file of fs.glob(glob, { "cwd": cwd })) {
			files.add(file.split(path.sep).join("/"));
		}
	}

	return [...files].toSorted();
}

// The files in a folder with tests in an isEntry block, so none has to be listed to be run (F-194). One with a block and no
// assertion is a command line.
export async function tested(cwd: string, parent: Logger = log): Promise<string[]> {
	using span = parent.span("silo.test.tested");

	const root = findRoot(cwd);
	const folder = repoPath(root, cwd);

	return (await filesOf(root, span)).filter((file) => /\.[cm]?[jt]sx?$/u.test(file) && (folder === "" || file.startsWith(folder + "/"))).filter(function(file) {
		const source = path.join(root, file);

		// (and isEntry, imported or its own: a block without is text, as a test that writes one has it)
		const [before, block] = fs.existsSync(source)
			? fs.readFileSync(source).split(/^if \(isEntry\(import\.meta\)\) \{$/mu)
			: [];

		return block?.includes("node:assert") === true && /^(?:import .*\bisEntry\b|function isEntry\()/mu.test(before);
	}).map((file) => path.posix.relative(folder, file)).toSorted();
}

export async function runTests(files: string[], runner: string, cwd: string, parent: Logger = log): Promise<{ "status": number; "runs": RunEnvelope[] }> {
	using span = parent.span("silo.test.run", { "runner": runner });

	const [command, ...args] = runner.split(" ");
	const folder = await fs.mkdtemp(path.join(fs.tmpdir(), "silo-"));

	try {
		const destination = path.join(folder, "reported.jsonl");

		const { error, status } = await profiled(files.map((file) => path.resolve(cwd, file)), findRoot(cwd), (env) => spawnSync(command, [
			...args,
			"--test-reporter=spec",
			"--test-reporter-destination=stdout",
			"--test-reporter=" + REPORTER,
			"--test-reporter-destination=" + destination,
			...files
		], { "cwd": cwd, "env": env, "stdio": "inherit" }), span);

		// (a runner that can't be started is an error, not a failing run)
		if (error !== undefined) {
			throw error;
		}

		const reported: Reported[] = fs.readFileSync(destination).split("\n").filter((line) => line !== "").map((line) => JSON.parse(line));

		const root = findRoot(cwd);
		const byFile = Object.groupBy(reported, (test) => repoPath(root, test.file));

		return {
			"status": status,
			"runs": Object.entries(byFile).map(([file, tests]) => runEntry(file, runner + " " + file, tests[0].at, tests.map((test) => ({
				"id": testId(file, test.titles),
				"outcome": test.outcome,
				"ms": test.ms
			})), root))
		};
	} finally {
		await fs.rm(folder, { "force": true, "recursive": true });
	}
}

export async function runInline(files: string[], runner: string, cwd: string, parent: Logger = log): Promise<{ "status": number; "runs": RunEnvelope[] }> {
	using span = parent.span("silo.test.inline", { "runner": runner });

	const [command, ...args] = runner.split(" ");
	const root = findRoot(cwd);

	const entries = files.filter((file) => fs.readFileSync(path.join(cwd, file)).includes("isEntry(import.meta)"));
	const runs = await profiled(entries.map((file) => path.resolve(cwd, file)), root, (env) => entries.map(function(file) {
		const entry = repoPath(root, path.resolve(cwd, file));
		const startedAt = new Date().toISOString();
		const started = performance.now();
		const { error, status } = spawnSync(command, [...args, file], { "cwd": cwd, "env": env, "stdio": "inherit" });

		if (error !== undefined) {
			throw error;
		}

		return runEntry(entry, runner + " " + file, startedAt, [
			{
				"id": testId(entry, []),
				"outcome": status === 0
					? "pass"
					: "fail",
				"ms": performance.now() - started
			}
		], root);
	}), span);

	return {
		"status": runs.some((run) => run.exit !== 0)
			? 1
			: 0,
		"runs": runs
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { findAndReplace, withRepo } = await import("@brianjenkins94/backlog/repo");

	const files = {
		"src/passes.ts": "function isEntry(meta: ImportMeta) {\n\treturn meta.url !== \"\";\n}\n\nif (isEntry(import.meta)) {\n\tconsole.log(\"Passed.\");\n}\n",
		"src/fails.ts": "function isEntry(meta: ImportMeta) {\n\treturn meta.url !== \"\";\n}\n\nif (isEntry(import.meta)) {\n\tprocess.exitCode = 1;\n}\n",
		"src/untested.ts": "export const untested = true;\n",
		"test/sum.test.mjs": "import { test } from \"node:test\";\nimport assert from \"node:assert\";\n\ntest(\"Sum\", async function(t) {\n\tawait t.test(\"adds\", function() {\n\t\tassert.equal(1 + 1, 2);\n\t});\n\n\tawait t.test(\"subtracts\", function() {\n\t\tassert.equal(1 - 1, 1);\n\t});\n});\n"
	};

	await withRepo(files, async function(repo) {
		assert.deepEqual(await matched("src/*.ts,src/passes.ts", repo), [
			"src/fails.ts",
			"src/passes.ts",
			"src/untested.ts"
		]);

		const inline = await runInline(["src/fails.ts", "src/passes.ts", "src/untested.ts"], "node", repo);

		assert.equal(inline.status, 1);
		assert.deepEqual(inline.runs.map((run) => run.tests.map((test) => [test.id, test.outcome])), [
			[
				["src/fails.ts#", "fail"]
			],
			[
				["src/passes.ts#", "pass"]
			]
		]);

		// (each with the version of its file git has for it, so a test's history says over how many it's passed)
		assert.deepEqual(inline.runs[0].files, { "src/fails.ts": "d8c00512d660196f948bd2b260468ea03ccee7ca" });

		// A runner that can't be started is an error, not a failing test: Node says it isn't there, and the editor, where
		// nothing but node can be spawned, says it can't start one, and a test that never ran isn't reported as failed.
		await assert.rejects(async () => runInline(["src/passes.ts"], "silo-no-such-runner", repo), { "code": /^(?:ENOENT|ENOSYS)$/u });

		const ran = await runTests(["test/sum.test.mjs"], "node --test", repo);

		assert.equal(ran.status, 1);
		assert.deepEqual(ran.runs.map((run) => [
			run.entry,
			run.exit,
			run.tests.map((test) => [test.id, test.outcome])
		]), [
			[
				"test/sum.test.mjs",
				1,
				[
					["test/sum.test.mjs#Sum › adds", "pass"],
					["test/sum.test.mjs#Sum › subtracts", "fail"]
				]
			]
		]);
	});

	// A package's own, wherever in it they are: not a command line's block, nor one that's text in another file's test, nor
	// another package's.
	const imported = "import { isEntry } from \"@brianjenkins94/util/env\";\n\n";
	const block = "if (isEntry(import.meta)) {\n\tconst assert = (await import(\"node:assert\")).strict;\n}\n";

	await withRepo({
		...findAndReplace,
		"packages/one/src/deep/sum.ts": imported + block,
		"packages/one/kept.tsx": imported + block,
		"packages/one/cli.ts": imported + "if (isEntry(import.meta)) {\n\tawait run(app);\n}\n",
		"packages/one/test/written.ts": "await write(\"a.ts\", `\n" + block + "`);\n",
		"packages/one/notes.txt": imported + block,
		"packages/two/sum.ts": imported + block
	}, async function(repo) {
		assert.deepEqual(await tested(path.join(repo, "packages/one")), ["kept.tsx", "src/deep/sum.ts"]);
		assert.deepEqual(await tested(repo), ["packages/one/kept.tsx", "packages/one/src/deep/sum.ts", "packages/two/sum.ts"]);
	});
}
