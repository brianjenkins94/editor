import { isEntry } from "@brianjenkins94/util/env";
import { juvy } from "@brianjenkins94/util/juvy";
import { command, run, subcommands } from "@brianjenkins94/util/juvy/cli";
import { log, print } from "@brianjenkins94/util/logger";
import { findRoot } from "@brianjenkins94/util/silo/paths";
import { check, load, reportLines } from "../src";

export const app = subcommands({
	"name": "backlog",
	"description": "What's been decided about a codebase's features, checked against the repository and silo's test runs.",
	"commands": [
		command({
			"name": "check",
			"description": "Print the errors, then the findings by feature, then each question to decide, then the work summary. Exits 1 with errors, or when it could not run.",
			"config": juvy({
				"json": { "format": Boolean, "default": false, "doc": "Print the report as JSON." },
				"runs": { "format": Array, "default": [], "doc": "The run files this CI job wrote. Their outcomes are current, and only they can fail test.regressed." }
			}),
			"handler": async function(config) {
				using span = log.span("backlog.cli.check");

				const repo = findRoot(".");
				const model = await load(repo, {
					"runs": config.get("runs")
				}, span);
				const report = check(model, span);

				if (config.get("json") === true) {
					print(JSON.stringify(report, undefined, 2));
				} else {
					for (const line of reportLines(model, report, span)) {
						print(line);
					}
				}

				if (report.problems.some((problem) => problem.severity === "error")) {
					process.exitCode = 1;
				}
			}
		})
	]
});

if (isEntry(import.meta)) {
	await run(app);
}
