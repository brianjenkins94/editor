import type { Juvy } from "@brianjenkins94/util/juvy";
import type { NodeOutput } from "../../../programs/node-runner";
import type { CommandHost, Handler } from "../../catalog";

import { lifecycleOfSource } from "@brianjenkins94/editor-api/lifecycle";
import { EVAL_DIR, evaluated } from "../../../../shared/evaluated";
import { isNodeTestFile } from "../../../../shared/test-selection";
import { pipedIn, toBytes } from "../../bytes";
import { filesUnder, isGlob, matchesGlob } from "../../files";
import { pageSaid } from "../../page-said";
import { resolvePosix } from "../../paths";

export type NodeInvocation = ({ "file": string; "args": string[] } | { "code": string; "print": boolean; "module"?: boolean; "args": string[] } | { "tests": string[] }) & { "imports"?: string[] } | { "unsupported": string; "exitCode": number };

function invocationOf(config: Juvy): NodeInvocation {
	const program = config.get("program") as string[];
	const imports = config.get("import") as string[];
	const preloads = imports.length === 0
		? {}
		: { "imports": imports };

	if (config.get("version") === true) {
		return {
			"code": "process.version",
			"print": true,
			"args": [],
			...preloads
		};
	}

	if (config.get("eval") !== "" || config.get("print") !== "") {
		const print = config.get("print") !== "";

		return {
			"code": config.get(print ? "print" : "eval") as string,
			"print": print,
			"module": config.get("inputType") === "module",
			"args": program,
			...preloads
		};
	}

	if (config.get("test") === true) {
		return { "tests": program, ...preloads };
	}

	if (program.length === 0) {
		return { "unsupported": "node: there's no REPL here yet — `node -e` runs a line of code, `node` with a file runs a program", "exitCode": 0 };
	}

	return {
		"file": program[0],
		"args": program.slice(1),
		...preloads
	};
}

export function create({ runner, writeLive, typing, screen, captured, origin }: CommandHost): Handler {
	return async (config, ctx) => {
		const invocation = invocationOf(config);
		const collected = { "out": "", "err": "" };
		const output: NodeOutput = captured()
			? (stream, data) => {
					collected[stream === "err"
						? "err"
						: "out"] += data;
				}
			: writeLive;
		const result = (exitCode: number, stderr = ""): { "stdout": string; "stderr": string; "exitCode": number } => ({ "stdout": collected.out, "stderr": collected.err + stderr, "exitCode": exitCode });

		if ("unsupported" in invocation) {
			return { "stdout": "", "stderr": invocation.unsupported + "\n", "exitCode": invocation.exitCode };
		}

		if ("tests" in invocation) {
			const files = invocation.tests.length === 0
				? await filesUnder(ctx, ctx.cwd, isNodeTestFile)
				: (await Promise.all(invocation.tests.map(async (each) => (isGlob(each)
						? filesUnder(ctx, ctx.cwd, (path) => matchesGlob(each, path))
						: [each])))).flat();

			if (files.length === 0) {
				return { "stdout": "", "stderr": `node: no test files under ${ctx.cwd}\n`, "exitCode": 1 };
			}

			let exitCode = 0;

			for (const file of files) {
				output("out", `▶ ${file}\n`);

				const ran = await runFile(file, [], `node --test ${file}`);

				exitCode ||= ran.exitCode;

				if (ctx.signal?.aborted === true) {
					break;
				}
			}

			return result(exitCode);
		}

		let scratch: string | undefined;

		if ("code" in invocation) {
			const { path, text } = evaluated(invocation.code, invocation.print, invocation.module);

			scratch = path;
			await ctx.fs.mkdir(EVAL_DIR, { "recursive": true });
			await ctx.fs.writeFile(scratch, text);
		}

		try {
			const title = "code" in invocation
				? `node ${invocation.print ? "-p" : "-e"} ${invocation.code}`
				: ["node", invocation.file, ...invocation.args].join(" ");

			return await runFile("code" in invocation
				? scratch
				: invocation.file, invocation.args, title);
		} finally {
			if (scratch !== undefined) {
				await ctx.fs.rm(scratch, { "force": true }).catch(() => undefined);
			}
		}

		// (a folder runs its index, as tsx runs it)
		async function entryOf(path: string): Promise<string> {
			const stat = await ctx.fs.stat(path).catch(() => undefined);

			if (stat?.isDirectory !== true) {
				return path;
			}

			for (const extension of [
				".ts",
				".tsx",
				".mts",
				".cts",
				".js",
				".mjs",
				".cjs"
			]) {
				const index = `${path}/index${extension}`;

				if (await ctx.fs.stat(index).then(() => true, () => false)) {
					return index;
				}
			}

			return path;
		}

		// (what's piped to node is the program's stdin, ended as the pipe is, in place of what's typed in the terminal)
		function stdinOf(typed: typeof typing): typeof typing {
			const piped = pipedIn(ctx);

			return piped === undefined
				? typed
				: function(type) {
					type?.(new TextDecoder().decode(toBytes(piped)));
					type?.(null);
				};
		}

		async function runFile(target: string, programArgs: string[], title: string): Promise<{ "stdout": string; "stderr": string; "exitCode": number }> {
			const terminal = screen === undefined
				? undefined
				: { ...screen, "reads": pipedIn(ctx) === undefined, "writes": !captured() };
			const env = {
				// (as xterm, which shows it, sets them for the programs it runs)
				...terminal?.writes === true
					? { "TERM": "xterm-256color", "COLORTERM": "truecolor" }
					: {},
				...ctx.exportedEnv ?? Object.fromEntries(ctx.env)
			};
			const file = await entryOf(resolvePosix(ctx.cwd, target));
			const controller = new AbortController();

			if (ctx.signal !== undefined) {
				if (ctx.signal.aborted) {
					controller.abort();
				} else {
					ctx.signal.addEventListener("abort", () => {
						controller.abort();
					}, { "once": true });
				}
			}

			const source = await ctx.fs.readFile(file).catch(() => undefined);
			const guess = source === undefined
				? undefined
				: lifecycleOfSource(source);
			const kind = guess?.lifecycle ?? "task";
			const event = Object.fromEntries(ctx.env)["npm_lifecycle_event"] ?? env["npm_lifecycle_event"];
			const run = runner.runs.start({
				"title": event === undefined
					? title
					: "npm run " + event,
				"kind": kind,
				"cwd": ctx.cwd,
				"origin": origin,
				"entry": file,
				"runtime": "tsval"
			}, () => {
				controller.abort();
			});
			// (the port its window is onto)
			let shown: number | undefined;
			const { heard, pageOf } = pageSaid();
			const ended = (exitCode: number): { "stdout": string; "stderr": string; "exitCode": number } => {
				if (shown !== undefined) {
					runner.closeWindow(shown);
				}

				run.end(exitCode, controller.signal.aborted);

				return result(exitCode);
			};

			const listening = (port: number): void => {
				run.update({ "kind": "service", "port": port, "served": true });

				// (a package's dev script opens a window onto what it serves, as `vite` does, F-54)
				if (event === "dev" && shown === undefined) {
					shown = port;
					void pageOf(port).then((path) => {
						runner.openWindow(port, path);
					});
				}
			};

			try {
				return ended(await runner.debug(file, ctx.cwd, {
					"run": run.id,
					"onOutput": function(stream, data) {
						output(stream, data);
						heard(data);
					},
					"signal": controller.signal,
					"args": programArgs,
					"env": env,
					"runtimeArgs": ("imports" in invocation
						? invocation.imports ?? []
						: []).flatMap((each) => ["--import", each]),
					"onListening": listening,
					"typing": stdinOf(typing),
					"terminal": terminal
				}));
			} catch (error) {
				run.end(1);

				return result(1, `node: ${error instanceof Error
					? error.message
					: String(error)}\n`);
			}
		}
	};
}
