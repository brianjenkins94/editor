/**
 * node:test's report, as silo reads it back from a CI's log (`silo test`, packages/silo/README.md decision 20): a line a
 * test, `silo:test {"file", "titles", "outcome", "ms"}`, its file from the repository's top (SILO_ROOT, else the working
 * folder) — what the spec reporter beside it doesn't say. A suite's own line isn't one: its tests are.
 *
 * And each test file's run, as a run entry (lib's silo/evidence `RunEnvelope`, with its `tests`) in the repository's
 * `.silo/runs/<user>.jsonl`, when it has a `.silo`: a test run is a run, wherever it ran, and a test's history is read from
 * them (Features and Tests' Runs column, `runs_history`).
 *
 *   node --test --test-reporter=spec --test-reporter-destination=stdout \
 *     --test-reporter=@brianjenkins94/silo/reporter --test-reporter-destination=stdout …
 */
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import * as os from "node:os";
import * as path from "node:path";
import { envelopeLine, testId, userSlug } from "@brianjenkins94/util/silo/evidence";
import { runsPath, SILO_DIR } from "@brianjenkins94/util/silo/layout";
import * as fs from "@brianjenkins94/util/fs";

// (as its real path: node:test names a file by its own, so a root behind a symlink — macOS's /var — reads as one)
const ROOT = await fs.realpath(process.env.SILO_ROOT ?? process.cwd()).catch(() => process.env.SILO_ROOT ?? process.cwd());

/** The line silo looks for. */
export const MARK = "silo:test ";

const OS = { "darwin": "macos", "win32": "windows", "linux": "linux", "android": "android" };

const git = (...args) => {
	try {
		return execFileSync("git", args, { "cwd": ROOT, "encoding": "utf8", "stdio": ["ignore", "pipe", "ignore"] }).trim();
	} catch {
		return "";
	}
};

/** Each test file's run, written as a run entry, when the repository keeps them. */
async function keepRuns(files) {
	if (files.size === 0 || !fs.existsSync(path.join(ROOT, SILO_DIR))) {
		return;
	}

	const user = userSlug(`[user]\n\temail = ${git("config", "user.email")}\n\tname = ${git("config", "user.name")}\n`) ?? "local";
	const commit = git("rev-parse", "HEAD");
	const environment = { "runtime": "node", "engine": `node-${process.versions.node.split(".")[0]}`, "os": OS[process.platform] ?? "unknown", "cores": os.availableParallelism(), "name": "default" };
	const lines = [...files].map(([file, run]) => {
		const source = fs.existsSync(path.join(ROOT, file)) ? fs.readFileSync(path.join(ROOT, file), { "encoding": null }) : undefined;
		const oid = source === undefined ? undefined : createHash("sha1").update(`blob ${String(source.length)}\0`).update(source).digest("hex");

		return envelopeLine({ "type": "run", "id": randomUUID(), "title": `node --test ${file}`, "entry": file, "cwd": "", "startedAt": run.startedAt, "endedAt": new Date().toISOString(), "exit": run.tests.some((test) => test.outcome === "fail") ? 1 : 0, "user": user, "environment": environment, ...commit === "" ? {} : { "commit": commit }, "files": oid === undefined ? {} : { [file]: oid }, "tests": run.tests });
	});
	const into = path.join(ROOT, runsPath(user));

	fs.mkdirSync(path.dirname(into), { "recursive": true });
	await fs.appendFile(into, lines.join(""));
}

export default async function* reporter(source) {
	// (each file's open tests by depth, for the titles of the ones inside them)
	const open = new Map();
	// (each file's run so far: when it started, and its tests as they came out)
	const runs = new Map();

	for await (const event of source) {
		const { data } = event;

		if (event.type === "test:start") {
			const stack = open.get(data.file) ?? [];

			stack.length = data.nesting;
			stack.push(data.name);
			open.set(data.file, stack);
		} else if ((event.type === "test:pass" || event.type === "test:fail") && data.details?.type !== "suite") {
			const titles = [...(open.get(data.file) ?? []).slice(0, data.nesting), data.name];
			const outcome = data.skip !== undefined ? "skip" : data.todo !== undefined ? "todo" : event.type === "test:pass" ? "pass" : "fail";

			const file = data.file === undefined ? undefined : path.relative(ROOT, data.file).split(path.sep).join("/");

			if (file !== undefined) {
				const run = runs.get(file) ?? { "startedAt": new Date(Date.now() - (data.details?.duration_ms ?? 0)).toISOString(), "tests": [] };
				// (a file that failed as a whole — it didn't load, say — is reported as a test named by its own path: the file itself)
				const itself = data.nesting === 0 && path.resolve(data.name) === path.resolve(data.file);

				run.tests.push({ "id": testId(file, itself ? [] : titles), "outcome": outcome, ...data.details?.duration_ms === undefined ? {} : { "ms": data.details.duration_ms } });
				runs.set(file, run);
			}

			yield `${MARK}${JSON.stringify({ "file": file, "titles": titles, "outcome": outcome, "ms": data.details?.duration_ms })}\n`;
		}
	}

	await keepRuns(runs);
}
