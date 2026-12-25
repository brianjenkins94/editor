import { lineOf, load } from "@brianjenkins94/backlog";
import { isEntry } from "@brianjenkins94/util/env";
import { juvy } from "@brianjenkins94/util/juvy";
import { command, run, subcommands } from "@brianjenkins94/util/juvy/cli";
import { log, print } from "@brianjenkins94/util/logger";
import { findRoot } from "@brianjenkins94/util/silo/paths";
import { reduce } from "@brianjenkins94/util/silo/reduce";
import { gitUser } from "@brianjenkins94/util/silo/runs";
import { check } from "../src/check";
import { keep } from "../src/runs";
import { matched, runInline, runTests, tested } from "../src/test";

export const app = subcommands({
	"name": "silo",
	"description": "What a program's runs and code say about it, derived, never kept by hand.",
	"commands": [
		command({
			"name": "install",
			"description": "Install with the project's package manager, taking nothing published in the last week but a version pinned exactly. Exits 1 when the install fails.",
			"config": juvy({
				"packages": {
					"format": Array,
					"default": [],
					"positional": "rest",
					"doc": "What to add, as the package manager takes them. None installs the project's own dependencies."
				},
				"min-age": { "format": Number, "default": 7, "doc": "The youngest a version may be, in days." }
			}),
			"handler": function() {
				throw new Error("Not yet implemented.");
			}
		}),
		command({
			"name": "check",
			"description": "Where the code or its runs disagree with what's been decided: a way in no feature declares, one declared that's gone, a dead end, or a package doing more than its baseline allows. Exits 1 on an error.",
			"config": juvy({}),
			"handler": async function() {
				using span = log.span("silo.cli.check");

				const repo = findRoot(".");
				const problems = check(await load(repo, {}, span), repo, span);

				for (const problem of problems) {
					print(lineOf(problem));
				}

				if (problems.some((problem) => problem.severity === "error")) {
					process.exitCode = 1;
				}
			}
		}),
		command({
			"name": "test",
			"description": "Run the tests a change needs, and keep each file's run, and in Node where its time went, in .silo/local/. Exits 1 when a test fails.",
			"config": juvy({
				"files": { "format": String, "default": "", "doc": "The test files the runner would run: globs from the working folder, comma-separated. With none, --inline runs every file there whose isEntry block has tests." },
				"run": { "format": String, "default": "", "doc": "The runner's command. The files selected and silo's reporter are added." },
				"inline": { "format": Boolean, "default": false, "doc": "Each file is a script with its tests under isEntry, run on its own: it passed if it exits 0. A file without isEntry is skipped." },
				"out": {
					"format": String,
					"default": "",
					"env": "SILO_OUT",
					"doc": "A file to also add this run to: CI's own runs, for backlog check --runs."
				}
			}),
			"handler": async function(config) {
				using span = log.span("silo.cli.test");

				const cwd = process.cwd();

				const inline = config.get("inline") === true;
				const files = inline && config.get("files") === ""
					? await tested(cwd, span)
					: await matched(config.get("files"), cwd, span);

				const { status, runs } = inline
					? await runInline(files, config.get("run"), cwd, span)
					: await runTests(files, config.get("run"), cwd, span);

				process.exitCode = status;

				await keep(runs, config.get("out"), cwd, span);
			}
		}),
		command({
			"name": "reduce",
			"description": "Write what a commit shares of your runs on this machine, .silo/runs/ and .silo/evidence/, as the editor does before a commit of everything.",
			"config": juvy({}),
			"handler": async function() {
				using span = log.span("silo.cli.reduce");

				const root = findRoot(".");
				const { files, runs, of } = await reduce(root, gitUser(root) ?? "local", undefined, span);

				print(`${files} files of evidence and ${runs} of ${of} runs to share.`);
			}
		})
	]
});

if (isEntry(import.meta)) {
	await run(app);
}
