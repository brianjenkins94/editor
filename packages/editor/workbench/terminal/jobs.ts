import type { Bash, ResolvedCommandContext } from "just-bash/browser";
import type { NodeOutput } from "../programs/node-runner";
import type { CommandResult } from "./catalog";
import { isEntry } from "@brianjenkins94/util/env";

// A line's `a & b` (F-51): just-bash runs what's before the & to its end first, so its lines are rewritten as they're
// read, and what's before an & is started in a shell of its own.

export interface Job {
	"number": number;
	// (what $! is, and what kill and wait take)
	"id": number;
	"line": string;
	"state": "running" | "done" | "stopped";
	"exitCode": number;
	"ended": Promise<void>;
	"stop": () => void;
}

export interface Jobs {
	"list": () => Job[];
	// (by its id, or its number as %1)
	"find": (said: string) => Job | undefined;
	"start": (job: { "text": string; "line": string; "cwd": string; "env": Record<string, string> }) => Job;
	"stopAll": () => void;
}

// Where a job's output goes as it's written: each stream to the terminal, a file, or nowhere (/dev/null).
export interface JobOutput {
	"write": NodeOutput;
	"into": (to: { "out"?: string | null; "err"?: string | null }) => Promise<void>;
}

// What makes a shell for a job, over the same files and commands as the terminal's: what its programs print goes to
// `output`, unless it's `captured`, by a pipe.
export type JobShell = (output: JobOutput, captured: () => boolean, jobs: Jobs) => Bash;

interface AstNode { "type": string; [key: string]: unknown }

interface Redirection extends AstNode { "fd": number | null; "operator": string; "target": AstNode }

interface CommandNode extends AstNode { "redirections"?: Redirection[] }

interface Statement extends AstNode { "background": boolean; "sourceText"?: string; "pipelines": { "commands": CommandNode[] }[] }

const isNode = (value: unknown): value is AstNode => typeof value === "object" && value !== null;

function literalOf(word: AstNode | null | undefined): string | undefined {
	const parts = word?.["parts"] as { "type": string; "value"?: string }[] | undefined;

	return parts?.length === 1 && parts[0].type === "Literal"
		? parts[0].value
		: undefined;
}

const quoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

// just-bash's own parser and printer, which it gives only through a transform.
function printing(shell: Bash) {
	const own = new (shell.constructor as typeof Bash)();
	let given: Statement[] | undefined;

	own.registerTransformPlugin({
		"name": "print",
		"transform": ({ ast }) => ({
			"ast": given === undefined
				? ast
				: { ...ast, "statements": given as unknown as typeof ast.statements }
		})
	});

	return {
		"parse": (text: string): Statement[] => own.transform(text).ast.statements as unknown as Statement[],
		"print": function(statements: Statement[]): string {
			given = statements;

			try {
				return own.transform(":").script.trim();
			} finally {
				given = undefined;
			}
		}
	};
}

type Printing = ReturnType<typeof printing>;

// A command's output redirections as where each stream goes, or undefined where they say something else.
function destinations(redirections: Redirection[]): Record<"out" | "err", { "how": string; "word": string | AstNode }> | undefined {
	const to: Record<"out" | "err", { "how": string; "word": string | AstNode }> = {
		"out": { "how": "-", "word": "-" },
		"err": { "how": "-", "word": "-" }
	};

	for (const { fd, operator, target } of redirections) {
		const file = {
			"how": operator.endsWith(">>")
				? "append"
				: "write",
			"word": target
		};

		if (operator === "&>" || operator === "&>>") {
			to.out = file;
			to.err = { "how": "same", "word": "-" };
		} else if ([">", ">>", ">|"].includes(operator) && (fd === null || fd === 1 || fd === 2)) {
			to[fd === 2
				? "err"
				: "out"] = file;
		} else if (operator === ">&" && fd === 2 && literalOf(target) === "1") {
			to.err = {
				"how": to.out.how === "-"
					? "-"
					: "same",
				"word": "-"
			};
		} else {
			return undefined;
		}
	}

	return to;
}

// A job's line with each file its commands write to given to the job's output, so a server's log is there to read while it
// runs: just-bash writes a redirect's file once its command has ended.
function followed(text: string, { parse, print }: Printing): { "text": string; "piped": boolean } {
	const statements = parse(text);
	const wrapped: (() => void)[] = [];
	let piped = false;

	for (const { pipelines } of statements) {
		for (const pipeline of pipelines) {
			const [command] = pipeline.commands;
			const outputs = (command.redirections ?? []).filter(({ operator }) => operator.includes(">"));

			piped ||= pipeline.commands.length > 1;

			const to = pipeline.commands.length > 1 || outputs.length === 0
				? undefined
				: destinations(outputs);

			if (to === undefined) {
				piped ||= outputs.length > 0;
				continue;
			}

			wrapped.push(function() {
				const [group] = parse(`{ __into ${to.out.how} - ${to.err.how} -\n:\n__from "$?"\n} >> /dev/null`)[0].pipelines[0].commands as (CommandNode & { "body": Statement[] })[];
				const { args } = group.body[0].pipelines[0].commands[0] as unknown as { "args": AstNode[] };

				for (const [at, { word }] of [
					[1, to.out],
					[3, to.err]
				] as const) {
					if (typeof word !== "string") {
						args[at] = word;
					}
				}

				group.body[1].pipelines[0].commands = [
					{
						...command,
						"redirections": command.redirections.filter((each) => !outputs.includes(each))
					}
				];
				// (what its commands print other than as they run is written as they end, after what was)
				group.redirections = outputs.map((each) => ({
					...each,
					"operator": { ">": ">>", ">|": ">>", "&>": "&>>" }[each.operator] ?? each.operator
				}));
				pipeline.commands = [group];
			});
		}
	}

	for (const wrap of wrapped) {
		wrap();
	}

	return {
		"text": print(statements),
		"piped": piped
	};
}

function outputTo(terminal: NodeOutput, append: (path: string, text: string) => Promise<void>): JobOutput & { "settled": () => Promise<void> } {
	let to: { "out"?: string | null; "err"?: string | null } = {};
	let written = Promise.resolve();
	let waiting: { "path": string; "text": string }[] = [];

	async function flush(): Promise<void> {
		const writing = waiting;

		waiting = [];

		for (const { path, text } of writing) {
			await append(path, text).catch(() => undefined);
		}
	}

	return {
		"write": function(stream, data) {
			const path = to[stream];

			if (path === undefined) {
				terminal(stream, data);
			} else if (path !== null) {
				const last = waiting.at(-1);

				if (last?.path === path) {
					last.text += data;
				} else {
					waiting.push({ "path": path, "text": data });
					written = written.then(flush);
				}
			}
		},
		"into": async function(next) {
			await written;
			to = next;
		},
		"settled": async () => written
	};
}

// (ids unlike a run's, which ps lists)
let started = 100;

export function createJobs(shellFor: JobShell, terminal: NodeOutput, append: (path: string, text: string) => Promise<void>): Jobs {
	const all: (Job & { "controller": AbortController })[] = [];

	const jobs: Jobs = {
		"list": () => all,
		"find": (said) => all.findLast((job) => said === String(job.id) || said === `%${String(job.number)}`),
		"start": function({ text, line, cwd, env }) {
			started += 1;

			const controller = new AbortController();
			const output = outputTo(terminal, append);
			let piped = false;
			const shell = shellFor(output, () => piped, jobs);
			const job: typeof all[number] = {
				"number": Math.max(0, ...all.filter(({ state }) => state === "running").map(({ number }) => number)) + 1,
				"id": started,
				"line": line,
				"state": "running",
				"exitCode": 0,
				"controller": controller,
				"ended": Promise.resolve(),
				"stop": function() {
					if (job.state === "running") {
						job.state = "stopped";
						job.exitCode = 143;
						controller.abort();
					}
				}
			};

			async function run(): Promise<void> {
				let exitCode = 1;

				try {
					const following = followed(text, printing(shell));

					({ piped } = following);

					const result = await shell.exec(following.text, { "cwd": cwd, "env": env, "signal": controller.signal });

					({ exitCode } = result);

					// (stopped, just-bash says only that it was)
					if (job.state === "running") {
						await output.into({});

						for (const [stream, data] of [
							["out", result.stdout],
							["err", result.stderr]
						] as const) {
							if (data !== "") {
								output.write(stream, data);
							}
						}
					}
				} catch (error) {
					output.write("err", `${error instanceof Error
						? error.message
						: String(error)}\n`);
				}

				await output.settled();

				if (job.state === "running") {
					job.state = "done";
					job.exitCode = exitCode;
				}
			}

			job.ended = run();
			all.push(job);

			return job;
		},
		"stopAll": function() {
			for (const job of all) {
				job.stop();
			}
		}
	};

	return jobs;
}

const done = (exitCode: number, stdout = "", stderr = ""): CommandResult => ({ "stdout": stdout, "stderr": stderr, "exitCode": exitCode });

async function waited(args: string[], ctx: ResolvedCommandContext, jobs: Jobs): Promise<CommandResult> {
	// (the jobs its own shell started, as bash waits: a server an earlier line started isn't one of a script's)
	const mine = (ctx.env.get("__jobs") ?? "").split(" ").filter((id) => id !== "");
	const wanted = args.filter((arg) => !arg.startsWith("-"));
	const stopped = Promise.withResolvers<void>();
	const listening = new AbortController();
	const unknown: string[] = [];
	let exitCode = 0;

	ctx.signal?.addEventListener("abort", () => {
		stopped.resolve();
	}, { "once": true, "signal": listening.signal });

	for (const said of wanted.length === 0
		? mine
		: wanted) {
		const job = jobs.find(said);

		if (job === undefined) {
			if (wanted.length > 0) {
				exitCode = 127;
				unknown.push(`wait: ${said}: no such job\n`);
			}

			continue;
		}

		await Promise.race([job.ended, stopped.promise]);

		if (ctx.signal?.aborted === true) {
			exitCode = 130;
			break;
		}

		exitCode = wanted.length === 0
			? 0
			: job.exitCode;
	}

	listening.abort();

	return done(exitCode, "", unknown.join(""));
}

const SAID = { "running": "Running", "done": "Done", "stopped": "Terminated" };

function listed(jobs: Jobs, told: Set<Job>): CommandResult {
	const lines = jobs.list().filter((job) => !told.has(job)).map(function(job) {
		// (one that's ended is said once)
		if (job.state !== "running") {
			told.add(job);
		}

		const said = job.state === "done" && job.exitCode !== 0
			? `Exit ${String(job.exitCode)}`
			: SAID[job.state];

		return `[${String(job.number)}]  ${String(job.id)} ${said.padEnd(12)} ${job.line}\n`;
	});

	return done(0, lines.join(""));
}

// `shell`, starting what's before an & as one of `jobs`, with wait, jobs, disown, nohup, and a kill that takes a job.
export function withJobs<T extends Bash>(shell: T, jobs: Jobs, output?: JobOutput): T {
	let printer: Printing | undefined;
	const told = new Set<Job>();
	const { commands } = shell as unknown as { "commands": Map<string, { "execute": (args: string[], ctx: ResolvedCommandContext) => Promise<CommandResult> }> };
	const kill = commands.get("kill");
	const register = (name: string, execute: (args: string[], ctx: ResolvedCommandContext) => Promise<CommandResult>): void => {
		shell.registerCommand({ "name": name, "execute": execute });
	};

	shell.registerTransformPlugin({
		"name": "jobs",
		"transform": function({ ast }) {
			const functions: Statement[] = [];

			// (a job's shell is its own, so it's given the line's functions, but for one named as a command it has)
			function defined(node: unknown): void {
				if (!isNode(node)) {
					return;
				}

				if (node.type === "FunctionDef") {
					const name = node["name"] as string;
					const [definition] = printer.parse(`type ${name} >/dev/null 2>&1 || :`);

					definition.pipelines[1].commands = [node];
					functions.push(definition);
				}

				Object.values(node).forEach(defined);
			}

			let prelude: string | undefined;

			(function visit(node: unknown): void {
				if (!isNode(node)) {
					return;
				}

				if (node.type === "ParameterExpansion" && node["parameter"] === "!") {
					node["parameter"] = "__job";
				}

				if (node.type === "SimpleCommand" && literalOf(node["name"] as AstNode) === "wait") {
					((node["name"] as AstNode)["parts"] as { "value": string }[])[0].value = "__wait";
				}

				if (node.type === "Statement" && node["background"] === true) {
					printer ??= printing(shell);

					if (prelude === undefined) {
						defined(ast);
						prelude = functions.length === 0
							? ""
							: printer.print(functions) + "\n";
					}

					const statement = node as Statement;
					const text = printer.print([
						{ ...statement, "background": false }
					]);
					const line = (statement.sourceText ?? text).trim();
					const [start] = printer.parse(`__job=$(__start ${quoted(prelude + text)} ${quoted(line.endsWith("&")
						? line
						: line + " &")}) __jobs="$__jobs $__job"`);

					Object.assign(statement, { "background": false, "operators": start["operators"], "pipelines": start.pipelines });

					return;
				}

				Object.values(node).forEach(visit);
			})(ast);

			return { "ast": ast };
		}
	});

	register("__start", async function([text, line], ctx) {
		const env = Object.fromEntries(ctx.env);

		delete env["__jobs"];

		const job = jobs.start({
			"text": text,
			"line": line,
			"cwd": ctx.cwd,
			"env": env
		});

		return Promise.resolve(done(0, `${String(job.id)}\n`, `[${String(job.number)}] ${String(job.id)}\n`));
	});
	register("__wait", async (args, ctx) => waited(args, ctx, jobs));
	register("jobs", async () => Promise.resolve(listed(jobs, told)));
	register("disown", async () => Promise.resolve(done(0)));
	register("nohup", async function(args, ctx) {
		const { stdout, stderr, exitCode } = await ctx.exec(args.map(quoted).join(" "), { "cwd": ctx.cwd, "signal": ctx.signal });

		return done(exitCode, stdout, stderr);
	});
	register("kill", async function(args, ctx) {
		const runs: string[] = [];
		const errors: string[] = [];
		// (a run or a job is stopped however it's asked, and -0 asks only whether it's there)
		const asks = args[0] === "-0";
		const wanted = args.filter((arg, at) => !arg.startsWith("-") && args[at - 1] !== "-s");

		for (const said of wanted) {
			const job = jobs.find(said);

			if (job === undefined) {
				runs.push(said);
			} else if (job.state !== "running") {
				errors.push(`kill: (${said}) - No such process\n`);
			} else if (!asks) {
				job.stop();
			}
		}

		const rest = kill === undefined || (runs.length === 0 && wanted.length > 0)
			? done(0)
			: await kill.execute(runs, ctx);

		return done(errors.length > 0
			? 1
			: rest.exitCode, rest.stdout, errors.join("") + rest.stderr);
	});

	if (output !== undefined) {
		register("__into", async function([outHow, outWord, errHow, errWord], ctx) {
			const paths: { "out"?: string | null; "err"?: string | null } = {};

			for (const [stream, how, word] of [
				["out", outHow, outWord],
				["err", errHow, errWord]
			] as const) {
				if (how === "same") {
					paths[stream] = paths.out;
				} else if (how !== "-") {
					const path = ctx.fs.resolvePath(ctx.cwd, word);

					paths[stream] = path === "/dev/null"
						? null
						: path;

					if (how === "write" && path !== "/dev/null") {
						await ctx.fs.writeFile(path, "");
					}
				}
			}

			await output.into(paths);

			return done(0);
		});
		register("__from", async function([exitCode]) {
			await output.into({});

			return done(Number(exitCode));
		});
	}

	return shell;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const module = await import("just-bash");
	const { InMemoryFs } = module;
	const files = new InMemoryFs({ "/w/.keep": "" });
	let shown = "";

	// (a command that says it's up, then runs until it's stopped, as a server does, printing as it goes)
	function shellFor(output: JobOutput, captured: () => boolean, others: Jobs): Bash {
		const serving = module.defineCommand("server", async function([name], ctx) {
			let collected = "";
			const print = (text: string): void => {
				if (captured()) {
					collected += text;
				} else {
					output.write("out", text);
				}
			};

			print(`${name} up\n`);
			await new Promise<void>(function(resolve) {
				ctx.signal?.addEventListener("abort", () => {
					resolve();
				}, { "once": true });
			});

			return { "stdout": collected, "stderr": "", "exitCode": 130 };
		});

		return withJobs(new module.Bash({
			"fs": files,
			"cwd": "/w",
			"customCommands": [serving]
		}), others, output);
	}

	const toTerminal: NodeOutput = (_, data) => {
		shown += data;
	};

	const jobs = createJobs(shellFor, toTerminal, async (path, text) => files.appendFile(path, text));
	const shell = shellFor(outputTo(toTerminal, async (path, text) => files.appendFile(path, text)), () => false, jobs);
	const line = async (typed: string, env: Record<string, string> = {}) => {
		const { stdout, stderr, exitCode } = await shell.exec(typed, { "cwd": "/w", "env": env });

		return [exitCode, stdout, stderr];
	};

	// A server started with & lets the line go on, its log is there to read while it runs, and kill ends it.
	assert.deepEqual(await line("cd / && cd /w && server web > web.log 2>&1 & sleep 0.1; cat web.log; kill -0 $! && kill $!; wait $!; echo $?"), [0, "web up\n143\n", `[1] ${String(started)}\n`]);

	// wait waits for each, and says what one came to; a line's own functions and variables are its jobs'.
	assert.deepEqual((await line("greet() { sleep 0.1; echo \"hello $1\" >> said; }; who=you; greet $who & greet me & wait; sort said")).slice(0, 2), [0, "hello me\nhello you\n"]);
	assert.deepEqual((await line("(sleep 0.05; exit 3) & wait %1; echo $?")).slice(0, 2), [0, "3\n"]);

	// What a job prints with nowhere else to go is the terminal's, a pipe in it is its own, and jobs says what's running.
	shown = "";
	await line("nohup echo one | tr a-z A-Z & wait");
	assert.equal(shown, "ONE\n");
	await line("jobs");
	assert.match(String((await line("server api & jobs"))[1]), /^\[1\] {2}\d+ Running {6}server api &\n$/u);

	// One an earlier line started isn't waited for by a later one that says nothing of it.
	assert.deepEqual(await line("wait; echo went on"), [0, "went on\n", ""]);
	jobs.stopAll();
	await Promise.all(jobs.list().map(async ({ ended }) => ended));
	assert.deepEqual(jobs.list().filter(({ state }) => state === "running"), []);
}
