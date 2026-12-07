import type { Logger } from "@brianjenkins94/util/logger";
import type { RanTest, RunEnvelope } from "@brianjenkins94/util/silo/evidence";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as path from "node:path";
import { isCI } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { log } from "@brianjenkins94/util/logger";
import { envelopeLine } from "@brianjenkins94/util/silo/evidence";
import { slug } from "@brianjenkins94/util/silo/layout";
import { siloPaths } from "@brianjenkins94/util/silo/paths";
import { appendRun, gitUser, nodeEnvironment } from "@brianjenkins94/util/silo/runs";

function git(cwd: string, ...args: string[]) {
	return execFileSync("git", args, { "cwd": cwd, "encoding": "utf8" }).trim();
}

export function rootOf(cwd: string) {
	return git(cwd, "rev-parse", "--show-toplevel");
}

export function repoPath(root: string, file: string) {
	return path.relative(root, file).split(path.sep).join("/");
}

// Who runs this, as the editor names them (D-6): the repository's owner in CI, else git's user, read from its config.
function userOf() {
	return (isCI
		? slug(process.env["GITHUB_REPOSITORY_OWNER"])
		: gitUser(process.cwd())) ?? "local";
}

export function runEntry(entry: string, title: string, startedAt: string, tests: RanTest[]): RunEnvelope {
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
		"files": {},
		"tests": tests
	};
}

export async function keep(runs: RunEnvelope[], out: string, cwd: string, parent: Logger = log) {
	using span = parent.span("silo.runs.keep", { "runs": runs.length, "out": out });

	const paths = siloPaths(rootOf(cwd));

	for (const run of runs) {
		await appendRun(paths, run);
	}

	if (out !== "") {
		await fs.appendFile(path.resolve(cwd, out), runs.map(envelopeLine).join(""));
	}
}
