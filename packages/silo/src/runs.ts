import type { Logger } from "@brianjenkins94/util/logger";
import type { RanTest, RunEnvelope } from "@brianjenkins94/util/silo/evidence";
import { createHash, randomUUID } from "node:crypto";
import * as path from "node:path";
import { isCI } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { log } from "@brianjenkins94/util/logger";
import { envelopeLine } from "@brianjenkins94/util/silo/evidence";
import { slug } from "@brianjenkins94/util/silo/layout";
import { findRoot, siloPaths } from "@brianjenkins94/util/silo/paths";
import { gitUser, keepRun, nodeEnvironment, packRuns } from "@brianjenkins94/util/silo/runs";

export function repoPath(root: string, file: string) {
	return path.relative(root, file).split(path.sep).join("/");
}

// Who runs this, as the editor names them (D-6): the repository's owner in CI, else git's user, read from its config.
function userOf() {
	return (isCI
		? slug(process.env["GITHUB_REPOSITORY_OWNER"])
		: gitUser(process.cwd())) ?? "local";
}

// The version of a file a run ran, git's blob id for it. (with the line endings git keeps, on Windows too)
function versionOf(file: string): string {
	const text = fs.readFileSync(file).replaceAll("\r\n", "\n");

	return createHash("sha1").update(`blob ${String(Buffer.byteLength(text))}\0${text}`).digest("hex");
}

// (with where its repository is, the version of the file it ran)
export function runEntry(entry: string, title: string, startedAt: string, tests: RanTest[], root?: string): RunEnvelope {
	return {
		"type": "run",
		"id": randomUUID(),
		"title": title,
		"entry": entry,
		"cwd": "",
		"startedAt": startedAt,
		"endedAt": new Date().toISOString(),
		"exit": tests.some((test) => test.outcome === "fail")
			? 1
			: 0,
		"user": userOf(),
		"environment": nodeEnvironment(),
		"files": root === undefined
			? {}
			: {
					[entry]: versionOf(path.join(root, entry))
				},
		"tests": tests
	};
}

export async function keep(runs: RunEnvelope[], out: string, cwd: string, parent: Logger = log) {
	using span = parent.span("silo.runs.keep", { "runs": runs.length, "out": out });

	const paths = siloPaths(findRoot(cwd));

	for (const run of runs) {
		await keepRun(paths, run);
	}

	for (const user of new Set(runs.map((run) => run.user))) {
		await packRuns(paths, user);
	}

	if (out !== "") {
		await fs.appendFile(path.resolve(cwd, out), runs.map((run) => envelopeLine(run)).join(""));
	}
}
