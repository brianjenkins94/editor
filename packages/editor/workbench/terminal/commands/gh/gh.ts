import type { Juvy } from "@brianjenkins94/util/juvy";
import type { CommandHost, CommandResult, Handler } from "../../catalog";
import { requestOnce } from "@brianjenkins94/hub";
import { isEntry } from "@brianjenkins94/util/env";

type Wire = Record<string, unknown>;

interface Step { "name": string; "status": string; "conclusion": string; "startedAt": string; "completedAt": string; "number": number }

interface Job extends Omit<Step, "number"> { "databaseId": number; "url": string; "steps": Step[] }

interface Run { "databaseId": number; "status": string; "conclusion": string; "workflowName": string; "headSha": string; "headBranch": string; "event": string; "displayTitle": string; "createdAt": string; "startedAt": string; "updatedAt": string; "url": string; "file": string }

const MOST = 100;
const FAILED = new Set(["failure", "timed_out", "startup_failure"]);
const PASSED = new Set(["success", "neutral", "skipped"]);

function text(value: unknown): string {
	return typeof value === "string"
		? value
		: "";
}

function stepOf(wire: Wire): Step {
	return {
		"name": text(wire["name"]),
		"number": Number(wire["number"]),
		"status": text(wire["status"]),
		"conclusion": text(wire["conclusion"]),
		"startedAt": text(wire["started_at"]),
		"completedAt": text(wire["completed_at"])
	};
}

function jobOf(wire: Wire): Job {
	const { number, ...job } = stepOf(wire);

	return {
		...job,
		"databaseId": Number(wire["id"]),
		"url": text(wire["html_url"]),
		"steps": ((wire["steps"] ?? []) as Wire[]).map(stepOf)
	};
}

// (named as gh's --json names them, but `file`, its workflow's, which --workflow takes too)
function runOf(wire: Wire): Run & Wire {
	return {
		"attempt": wire["run_attempt"],
		"databaseId": Number(wire["id"]),
		"status": text(wire["status"]),
		"conclusion": text(wire["conclusion"]),
		"name": text(wire["name"]),
		"workflowName": text(wire["name"]),
		"workflowDatabaseId": wire["workflow_id"],
		"number": wire["run_number"],
		"headSha": text(wire["head_sha"]),
		"headBranch": text(wire["head_branch"]),
		"event": text(wire["event"]),
		"displayTitle": text(wire["display_title"]),
		"createdAt": text(wire["created_at"]),
		"startedAt": text(wire["run_started_at"]),
		"updatedAt": text(wire["updated_at"]),
		"url": text(wire["html_url"]),
		"file": text(wire["path"]).split("/").at(-1).split("@")[0]
	};
}

function took(from: string, to: string): string {
	const seconds = Math.max(0, Math.round((Date.parse(to === ""
		? new Date().toISOString()
		: to) - Date.parse(from)) / 1000));
	const parts = [
		[
			Math.floor(seconds / 3600),
			"h"
		],
		[Math.floor(seconds / 60) % 60, "m"],
		[seconds % 60, "s"]
	] as const;
	const first = parts.findIndex(([count]) => count > 0);

	return first === -1
		? "0s"
		: parts.slice(first).map(([count, unit]) => String(count) + unit).join("");
}

function markOf({ status, conclusion }: { "status": string; "conclusion": string }): string {
	if (status !== "completed") {
		return "*";
	}

	if (conclusion === "skipped" || conclusion === "neutral") {
		return "-";
	}

	return conclusion === "success"
		? "✓"
		: "X";
}

function jobLines(job: Job, steps: boolean): string[] {
	return [
		`${markOf(job)} ${job.name}${job.startedAt === ""
			? ""
			: ` in ${took(job.startedAt, job.completedAt)}`} (ID ${String(job.databaseId)})`,
		...steps || FAILED.has(job.conclusion)
			? job.steps.map((step) => `  ${markOf(step)} ${step.name}`)
			: []
	];
}

// A job's log, each line with the job's name and its step's, as gh prints it. The log doesn't say its steps, so a line is
// the last step's that had started by its time, which GitHub gives to the second.
function logLines(job: Job, log: string, onlyFailed: boolean): string[] {
	const steps = job.steps.filter((step) => step.startedAt !== "" && step.conclusion !== "skipped").toSorted((one, other) => one.number - other.number);
	let at = "";

	return log.replace(/^\uFEFF/u, "").split("\n").filter((line) => line !== "").flatMap(function(line) {
		at = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)\S*Z /u.exec(line)?.[1] ?? at;

		const step = steps.findLast((each) => each.startedAt.slice(0, at.length) <= at) ?? steps[0];

		return onlyFailed && step !== undefined && !FAILED.has(step.conclusion)
			? []
			: [`${job.name}\t${step?.name ?? "UNKNOWN STEP"}\t${line}`];
	});
}

export function create({ hub, writeLive, captured }: CommandHost): Handler | Record<string, Handler> {
	async function repositoryOf(config: Juvy): Promise<string> {
		const named = config.get("repo") as string;

		if (named !== "") {
			return named.replace(/^(?:https:\/\/)?github\.com\//u, "");
		}

		const origin = await requestOnce(hub, "git.origin", undefined, { "timeoutMs": 10_000 }) as { "owner": string; "repo": string } | null;

		if (origin === null) {
			throw new Error("the workspace isn't a GitHub repository's: name one with --repo owner/name");
		}

		return `${origin.owner}/${origin.repo}`;
	}

	async function ask(repository: string, asked: Wire): Promise<Wire> {
		const answer = await requestOnce(hub, "github.actions", { "repository": repository, ...asked }, { "timeoutMs": 60_000 }) as Wire & { "signedIn": boolean; "refused"?: { "status": number; "message": string } };

		if (answer.refused !== undefined) {
			throw new Error(answer.refused.message + (answer.signedIn
				? ""
				: ". You aren't signed in with GitHub (the GitHub button, top right), and it tells others less"));
		}

		return answer;
	}

	async function runWith(repository: string, id: number): Promise<{ "run": Run & Wire; "jobs": Job[] }> {
		const answer = await ask(repository, { "run": id });

		return {
			"run": runOf(answer["run"] as Wire),
			"jobs": (answer["jobs"] as Wire[]).map(jobOf)
		};
	}

	async function listed(repository: string, config: Juvy): Promise<(Run & Wire)[]> {
		const [commit, branch, workflow, status, event] = [
			"commit",
			"branch",
			"workflow",
			"status",
			"event"
		].map((name) => config.get(name) as string);
		const limit = Math.min(MOST, config.get("limit") as number);
		const whole = /^[\da-f]{40}$/u.test(commit);
		// (GitHub takes a whole commit and a branch; the rest is looked for among the latest)
		const filtered = [workflow, status, event].some((each) => each !== "") || (commit !== "" && !whole);
		const answer = await ask(repository, {
			"limit": filtered
				? MOST
				: limit,
			...whole
				? { "commit": commit }
				: {},
			...branch === ""
				? {}
				: { "branch": branch }
		});

		return (answer["workflow_runs"] as Wire[]).map(runOf).filter((run) => run.headSha.startsWith(commit)
			&& (workflow === "" || [
				run.workflowName,
				run.file,
				String(run["workflowDatabaseId"])
			].includes(workflow))
			&& (status === "" || [run.status, run.conclusion].includes(status))
			&& (event === "" || run.event === event)).slice(0, limit);
	}

	const printed = (lines: string[], exitCode = 0): CommandResult => ({
		"stdout": lines.map((line) => line + "\n").join(""),
		"stderr": "",
		"exitCode": exitCode
	});

	const wrong = (message: string): CommandResult => ({ "stdout": "", "stderr": `gh: ${message}\n`, "exitCode": 1 });

	async function json(found: Wire | Wire[], config: Juvy, ctx: Parameters<Handler>[1]): Promise<CommandResult> {
		const fields = (config.get("json") as string).split(",");
		const missing = [found].flat().slice(0, 1).flatMap((each) => fields.filter((field) => field === "file" || !(field in each)));

		if (missing.length > 0) {
			return wrong(`Unknown JSON field: "${missing[0]}"`);
		}

		const only = (each: Wire): Wire => Object.fromEntries(fields.map((field) => [field, each[field]]));
		const said = JSON.stringify(Array.isArray(found)
			? found.map(only)
			: only(found));
		const jq = config.get("jq") as string;

		if (jq === "") {
			return printed([said]);
		}

		const { stdout, stderr, exitCode } = await ctx.exec(`jq -rc '${jq.replaceAll("'", "'\\''")}'`, { "cwd": ctx.cwd, "stdin": said });

		return { "stdout": stdout, "stderr": stderr, "exitCode": exitCode };
	}

	async function list(config: Juvy, ctx: Parameters<Handler>[1]): Promise<CommandResult> {
		const runs = await listed(await repositoryOf(config), config);

		if (config.get("json") !== "") {
			return json(runs, config, ctx);
		}

		return runs.length === 0
			? { "stdout": "", "stderr": "no runs found\n", "exitCode": 0 }
			: printed(runs.map((run) => [
					run.status,
					run.conclusion,
					run.displayTitle,
					run.workflowName,
					run.headBranch,
					run.event,
					String(run.databaseId),
					took(run.startedAt, run.status === "completed"
						? run.updatedAt
						: ""),
					run.createdAt
				].join("\t")));
	}

	const exitOf = (config: Juvy, run: Run): number => (config.get("exitStatus") === true && run.status === "completed" && !PASSED.has(run.conclusion)
		? 1
		: 0);

	async function view(id: number, config: Juvy, ctx: Parameters<Handler>[1]): Promise<CommandResult> {
		const repository = await repositoryOf(config);
		const { run, jobs } = await runWith(repository, id);
		const asked = config.get("job") as string;
		const chosen = jobs.filter((job) => asked === "" || String(job.databaseId) === asked);

		if (chosen.length === 0) {
			return wrong(asked === ""
				? `run ${String(id)} has no jobs yet`
				: `run ${String(id)} has no job ${asked}`);
		}

		if (config.get("json") !== "") {
			return json({ ...run, "jobs": jobs }, config, ctx);
		}

		if (config.get("log") === true || config.get("logFailed") === true) {
			const onlyFailed = config.get("logFailed") === true;
			const lines: string[] = [];

			// (GitHub has a job's log once the job ends)
			for (const job of chosen.filter((each) => each.status === "completed" && (!onlyFailed || FAILED.has(each.conclusion)))) {
				lines.push(...logLines(job, text((await ask(repository, { "job": job.databaseId }))["log"]), onlyFailed));
			}

			return lines.length === 0
				? {
						"stdout": "",
						"stderr": onlyFailed
							? "no step has failed\n"
							: "no job has ended, and GitHub has a job's log once it does\n",
						"exitCode": 0
					}
				: printed(lines, exitOf(config, run));
		}

		return printed([
			"",
			`${markOf(run)} ${run.headBranch} ${run.workflowName} · ${String(run.databaseId)}`,
			`${run.displayTitle}, by ${run.event}, ${run.createdAt}`,
			"",
			"JOBS",
			...chosen.flatMap((job) => jobLines(job, config.get("verbose") === true || asked !== "")),
			"",
			...chosen.some((job) => FAILED.has(job.conclusion))
				? [`What failed printed: gh run view ${String(id)} --log-failed`]
				: [],
			`View this run on GitHub: ${run.url}`
		], exitOf(config, run));
	}

	async function watch(id: number, config: Juvy, ctx: Parameters<Handler>[1]): Promise<CommandResult> {
		const repository = await repositoryOf(config);
		const said = new Set<number>();
		const lines: string[] = [];

		for (;;) {
			const { run, jobs } = await runWith(repository, id);

			for (const job of jobs.filter((each) => each.status === "completed" && !said.has(each.databaseId))) {
				said.add(job.databaseId);

				for (const line of jobLines(job, false)) {
					if (captured()) {
						lines.push(line);
					} else {
						writeLive("out", line + "\n");
					}
				}
			}

			if (run.status === "completed") {
				return printed([...lines, `${markOf(run)} ${run.headBranch} ${run.workflowName} · ${String(id)} completed with '${run.conclusion}'`], exitOf(config, run));
			}

			await new Promise<void>(function(resolve) {
				const timer = setTimeout(resolve, Math.max(1, config.get("interval") as number) * 1000);

				ctx.signal?.addEventListener("abort", function() {
					clearTimeout(timer);
					resolve();
				}, { "once": true });
			});

			if (ctx.signal?.aborted === true) {
				return printed(lines, 130);
			}
		}
	}

	return {
		"run": async (config, ctx) => {
			const [action, id, ...more] = config.get("asked") as string[];

			try {
				if (action === "list" || action === "ls") {
					return await list(config, ctx);
				}

				if (action !== "view" && action !== "watch") {
					return wrong(`gh run ${action ?? ""} isn't here: it has list, view <id> and watch <id>`);
				}

				if (!/^\d+$/u.test(id ?? "") || more.length > 0) {
					return wrong(`gh run ${action} takes one run's id, which gh run list gives`);
				}

				return await (action === "view"
					? view
					: watch)(Number(id), config, ctx);
			} catch (error) {
				return wrong(error instanceof Error
					? error.message
					: String(error));
			}
		}
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { Bash } = await import("just-bash");
	const { createHub, serve } = await import("@brianjenkins94/hub");
	const { "default": definition } = await import("./command");
	const { toCommand } = await import("../../invoke");

	// ann/app's CI, as GitHub answers for it: a run that passed, and one whose lint failed and whose test is still going, until
	// it's looked at again.
	const wire = (id: number, name: string, status: string, conclusion: string | null, sha: string) => ({
		"id": id,
		"name": name,
		"path": `.github/workflows/${name}.yml`,
		"status": status,
		"conclusion": conclusion,
		"head_sha": sha.repeat(40),
		"head_branch": "main",
		"event": "push",
		"display_title": "Say hello",
		"created_at": "2026-12-24T10:00:00Z",
		"run_started_at": "2026-12-24T10:00:00Z",
		"updated_at": "2026-12-24T10:03:14Z",
		"html_url": `https://github.com/ann/app/actions/runs/${String(id)}`
	});
	const step = (number: number, name: string, second: number, conclusion: string) => ({
		"number": number,
		"name": name,
		"status": "completed",
		"conclusion": conclusion,
		"started_at": `2026-12-24T10:00:0${String(second)}Z`,
		"completed_at": `2026-12-24T10:00:0${String(second + 1)}Z`
	});
	const lint = {
		"id": 71,
		"name": "lint",
		"status": "completed",
		"conclusion": "failure",
		"started_at": "2026-12-24T10:00:01Z",
		"completed_at": "2026-12-24T10:01:06Z",
		"html_url": "",
		"steps": [
			step(1, "Set up job", 1, "success"),
			step(2, "Run lint", 3, "failure")
		]
	};
	let looks = 0;
	const hub = createHub({ "id": "test" });

	serve(hub, "git.origin", () => ({ "owner": "ann", "repo": "app" }));
	serve(hub, "github.actions", (asked) => {
		const { repository, run, job } = asked as { "repository": string; "run"?: number; "job"?: number };

		if (repository !== "ann/app") {
			return {
				"signedIn": false,
				"refused": { "status": 404, "message": "GitHub 404: Not Found" }
			};
		}

		if (job !== undefined) {
			return { "signedIn": true, "log": "\uFEFF2026-12-24T10:00:01.5Z Runner 2\n2026-12-24T10:00:03.2Z app.ts\n  1:1 error\n" };
		}

		if (run !== undefined) {
			looks += 1;

			const ended = looks > 2;

			return {
				"signedIn": true,
				"run": wire(7, "ci", ended ? "completed" : "in_progress", ended ? "failure" : null, "b"),
				"jobs": [
					lint,
					{
						...lint,
						"id": 72,
						"name": "test",
						"status": ended ? "completed" : "in_progress",
						"conclusion": ended ? "success" : null
					}
				]
			};
		}

		return {
			"signedIn": true,
			"workflow_runs": [
				wire(7, "ci", "in_progress", null, "b"),
				wire(6, "cd", "completed", "success", "a"),
				wire(5, "ci", "completed", "success", "a")
			]
		};
	});

	const shell = new Bash({
		"customCommands": [
			toCommand(definition, create({
				"hub": hub,
				"captured": () => true
			} as unknown as CommandHost))
		]
	});

	const line = async (typed: string) => {
		const { stdout, stderr, exitCode } = await shell.exec(typed);

		return [exitCode, stdout + stderr];
	};

	assert.deepEqual(await line("gh run list --workflow ci --status success"), [0, "completed\tsuccess\tSay hello\tci\tmain\tpush\t5\t3m14s\t2026-12-24T10:00:00Z\n"]);
	assert.deepEqual(await line(`gh run list -c aaaaaaa --json name,conclusion -q '.[] | "\\(.name) \\(.conclusion)"'`), [0, "cd success\nci success\n"]);
	assert.deepEqual(await line("gh run list --commit $(printf 'a%.0s' $(seq 40)) --limit 1 --json databaseId"), [0, "[{\"databaseId\":6}]\n"]);
	assert.deepEqual(await line("gh run view 7 --log-failed | cut -f2-"), [0, "Run lint\t2026-12-24T10:00:03.2Z app.ts\nRun lint\t  1:1 error\n"]);
	assert.deepEqual(await line("gh run watch 7 --exit-status --interval 1"), [1, "X lint in 1m5s (ID 71)\n  ✓ Set up job\n  X Run lint\n✓ test in 1m5s (ID 72)\nX main ci · 7 completed with 'failure'\n"]);
	assert.match(String((await line("gh run list --repo bo/secret"))[1]), /Not Found\. You aren't signed in/u);
	assert.match(String((await line("gh pr list"))[1]), /isn't here/u);
}
