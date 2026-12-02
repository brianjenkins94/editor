import type { Logger } from "@brianjenkins94/util/logger";
import type { RanTest, RunEnvelope } from "@brianjenkins94/util/silo/evidence";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as os from "node:os";
import * as path from "node:path";
import { isCI } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { log } from "@brianjenkins94/util/logger";
import { envelopeLine } from "@brianjenkins94/util/silo/evidence";
import { runsPath, slug } from "@brianjenkins94/util/silo/layout";

function git(cwd: string, ...args: string[]) {
	return execFileSync("git", args, { "cwd": cwd, "encoding": "utf8" }).trim();
}

export function rootOf(cwd: string) {
	return git(cwd, "rev-parse", "--show-toplevel");
}

export function repoPath(root: string, file: string) {
	return path.relative(root, file).split(path.sep).join("/");
}

const user = slug(isCI
	? process.env["GITHUB_REPOSITORY_OWNER"]
	: git(".", "config", "user.name"));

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
		"user": user,
		"environment": {
			"runtime": "node",
			"engine": "node-" + process.versions.node.split(".")[0],
			"os": process.platform,
			"cores": os.availableParallelism(),
			"name": "default"
		},
		"files": {},
		"tests": tests
	};
}

export async function keep(runs: RunEnvelope[], out: string, cwd: string, parent: Logger = log) {
	using span = parent.span("silo.runs.keep", { "runs": runs.length, "out": out });

	const lines = runs.map(envelopeLine).join("");
	const kept = path.join(rootOf(cwd), runsPath(user));

	await fs.mkdir(path.dirname(kept), { "recursive": true });
	await fs.appendFile(kept, lines);

	if (out !== "") {
		await fs.writeFile(path.resolve(cwd, out), lines);
	}
}
