import type { ResolvedCommandContext } from "just-bash/browser";
import type { CommandHost, CommandResult, Handler } from "../../catalog";
import { EVAL_DIR } from "../../../../shared/evaluated";
import { isTestFile } from "../../../../shared/test-selection";
import { filesUnder, matchesGlob } from "../../files";
import { resolvePosix } from "../../paths";
import { inShell, quote } from "../npm/npm";

const CONFIGS = ["ts", "mts", "js", "mjs", "cts", "cjs"].map((extension) => `playwright.config.${extension}`);
const SERVER_MS = 60_000;

type Pattern = string | { "source": string; "flags": string };

interface Server { "command": string; "cwd"?: string; "port"?: number; "env"?: Record<string, string>; "reuseExistingServer"?: boolean; "timeout"?: number }

// A project's, over its config's own.
interface Project {
	"name"?: string;
	"dependencies"?: string[];
	"testDir"?: string;
	"testMatch": Pattern[];
	"testIgnore": Pattern[];
	"timeout"?: number;
	"retries"?: number;
	"expect"?: Record<string, unknown>;
	"use"?: { "defaultBrowserType"?: string; "browserName"?: string; [option: string]: unknown };
}

interface Config { "projects": Project[]; "servers": Server[] }

// (what a test file reads of the command, playwright-test.ts)
export interface Given extends Pick<Project, "expect" | "name" | "retries" | "timeout" | "use"> { "grep"?: string }

const NONE: Config = { "projects": [{ "testMatch": [], "testIgnore": [] }], "servers": [] };

// A config is a program: it's run, and says what the command reads of it on a line of its own.
function saying(config: string, mark: string): string {
	return `import * as loaded from ${JSON.stringify(config)};

const { projects, webServer, ...own } = loaded.default?.default ?? loaded.default ?? {};
const patterns = (given) => [given ?? []].flat().map((each) => (each instanceof RegExp ? { "source": each.source, "flags": each.flags } : String(each)));

console.log(${JSON.stringify(mark)} + JSON.stringify({
	"projects": (projects?.length > 0 ? projects : [{}]).map((project) => ({ ...own, ...project, "use": { ...own.use, ...project.use } })).map(({ name, dependencies, testDir, testMatch, testIgnore, timeout, retries, expect, use }) => ({ name, dependencies, testDir, timeout, retries, expect, use, "testMatch": patterns(testMatch), "testIgnore": patterns(testIgnore) })),
	"servers": [webServer ?? []].flat().map(({ command, cwd, env, port, url, reuseExistingServer, timeout }) => ({ command, cwd, env, reuseExistingServer, timeout, "port": port ?? (Number(new URL(url).port) || undefined) }))
}));
`;
}

const matches = (patterns: Pattern[], path: string): boolean => patterns.some((pattern) => (typeof pattern === "string"
	? matchesGlob(pattern, path)
	: new RegExp(pattern.source, pattern.flags).test(path)));

const failed = (why: string): CommandResult => ({ "stdout": "", "stderr": `playwright: ${why}\n`, "exitCode": 1 });

// The projects to run, each after those it depends on: `named`, or every one, that's this browser's.
function chosen(projects: Project[], named: string): { "run": Project[]; "others": Project[] } {
	const run = new Set<Project>();
	const others = new Set<Project>();
	const add = (project: Project): void => {
		if (run.has(project) || others.has(project)) {
			return;
		}

		if ((project.use?.browserName ?? project.use?.defaultBrowserType ?? "chromium") !== "chromium") {
			others.add(project);

			return;
		}

		projects.filter(({ name }) => project.dependencies?.includes(name)).forEach(add);
		run.add(project);
	};

	projects.filter(({ name }) => named === "" || name === named).forEach(add);

	return { "run": [...run], "others": [...others] };
}

export function create({ runner, session, writeLive, origin }: CommandHost): Record<string, Handler> {
	async function read(path: string, ctx: ResolvedCommandContext, controller: AbortController): Promise<Config | undefined> {
		const id = crypto.randomUUID().slice(0, 8);
		const file = `${EVAL_DIR}/playwright-config-${id}.mjs`;
		const mark = `config ${id} `;
		const cwd = path.slice(0, path.lastIndexOf("/"));
		const run = runner.runs.start({
			"title": `playwright's config, ${path.replace("/workspace/", "")}`,
			"kind": "task",
			"cwd": cwd,
			"origin": origin,
			"entry": path,
			"runtime": "tsval"
		}, () => {
			controller.abort();
		});
		let said: Config | undefined;
		let exitCode = 1;

		await ctx.fs.mkdir(EVAL_DIR, { "recursive": true });
		await ctx.fs.writeFile(file, saying(path, mark));

		try {
			exitCode = await runner.debug(file, cwd, {
				"run": run.id,
				"signal": controller.signal,
				"env": ctx.exportedEnv ?? Object.fromEntries(ctx.env),
				"onOutput": (stream, data) => {
					if (data.startsWith(mark)) {
						said = JSON.parse(data.slice(mark.length)) as Config;
					} else {
						writeLive(stream, data);
					}
				}
			});
		} finally {
			run.end(exitCode, controller.signal.aborted);
			await ctx.fs.rm(file, { "force": true }).catch(() => undefined);
		}

		return said;
	}

	const serving = (port: number | undefined) => runner.runs.runningService((run) => run.port === port && run.served === true) !== undefined;

	// The config's own servers, each a line of the shell's run beside the specs, up before the first of them: a failure's why.
	async function serve(servers: Server[], folder: string, ctx: ResolvedCommandContext, controller: AbortController): Promise<string | undefined> {
		// (one that names no port isn't waited for)
		for (const { command, cwd, env, port, timeout = SERVER_MS } of servers.filter((server) => server.reuseExistingServer !== true || !serving(server.port))) {
			let ended: string | undefined;

			void inShell(session, command, { ...ctx, "cwd": resolvePosix(folder, cwd ?? "."), "signal": controller.signal }, env).then(({ stdout, stderr, exitCode }) => {
				writeLive("out", stdout);
				writeLive("err", stderr);
				ended = `it ended, with ${String(exitCode)}`;
			}, (error: unknown) => {
				ended = String(error);
			});

			const up = (): boolean => port === undefined || serving(port);

			for (const until = Date.now() + timeout; !up();) {
				if (ended !== undefined || Date.now() > until) {
					return `the config's web server, ${command}, isn't serving port ${String(port)}: ${ended ?? `${String(timeout)} ms went by`}`;
				}

				await new Promise((resolve) => {
					setTimeout(resolve, 100);
				});
			}
		}

		return undefined;
	}

	return {
		"test": async (given, ctx) => {
			const controller = new AbortController();

			ctx.signal?.addEventListener("abort", () => {
				controller.abort();
			}, { "once": true });

			const asked = resolvePosix(ctx.cwd, given.get("config") as string || ".");
			const named = await ctx.fs.stat(asked).then((stat) => !stat.isDirectory, () => undefined);

			if (named === undefined) {
				return failed(`there's no ${asked}`);
			}

			const paths = named
				? [asked]
				: CONFIGS.map((name) => `${asked}/${name}`);
			const there = await Promise.all(paths.map(async (path) => ctx.fs.exists(path)));
			const path = paths.find((_, at) => there[at]);
			const folder = path === undefined
				? asked
				: path.slice(0, path.lastIndexOf("/"));
			const config = path === undefined
				? NONE
				: await read(path, ctx, controller);

			if (config === undefined) {
				return failed(`${path} didn't give a config`);
			}

			const words = given.get("files") as string[];
			const project = given.get("project") as string;
			const { run, others } = chosen(config.projects, project);

			if (run.length === 0 && others.length === 0) {
				return failed(`there's no project ${project}: there's ${config.projects.map(({ name }) => name).join(", ")}`);
			}

			for (const { name } of others) {
				writeLive("err", `playwright: ${name} isn't run: it's another browser's, and there's one here, this one\n`);
			}

			const runs = await Promise.all(run.map(async (each) => {
				const dir = resolvePosix(folder, each.testDir ?? ".");
				const under = await filesUnder(ctx, dir, (file) => (each.testMatch.length === 0
					? isTestFile(file)
					: matches(each.testMatch, `${dir}/${file}`)) && !matches(each.testIgnore, `${dir}/${file}`));

				return {
					"project": each,
					"files": under.map((file) => `${dir}/${file}`).filter((file) => words.length === 0 || words.some((word) => file.includes(word.replace(/^\.\//u, "").replace(/:\d+$/u, ""))))
				};
			}));
			const found = runs.filter(({ files }) => files.length > 0);

			if (found.length === 0) {
				return failed(`no spec under ${folder}${words.length === 0
					? ""
					: ` has ${words.join(" or ")} in its path`}`);
			}

			if (given.get("list") === true) {
				return { "stdout": [...new Set(found.flatMap(({ files }) => files))].map((each) => each + "\n").join(""), "stderr": "", "exitCode": 0 };
			}

			const timeout = given.get("timeout") as string;
			const retries = given.get("retries") as string;

			try {
				const why = await serve(config.servers, folder, ctx, controller);

				if (why !== undefined) {
					return failed(why);
				}

				const results: CommandResult[] = [];

				for (const { "project": each, files } of found) {
					const told: Given = {
						"name": each.name,
						"use": each.use,
						"expect": each.expect,
						"retries": retries === ""
							? each.retries
							: Number(retries),
						"timeout": timeout === ""
							? each.timeout
							: Number(timeout),
						"grep": given.get("grep") as string || undefined
					};

					results.push(await inShell(session, ["node", "--test", ...files].map(quote).join(" "), { ...ctx, "cwd": folder }, { "EDITOR_PLAYWRIGHT": JSON.stringify(told) }));
				}

				return {
					"stdout": results.map(({ stdout }) => stdout).join(""),
					"stderr": results.map(({ stderr }) => stderr).join(""),
					"exitCode": results.find(({ exitCode }) => exitCode !== 0)?.exitCode ?? 0
				};
			} finally {
				controller.abort();
			}
		}
	};
}
