import type { Bash, ResolvedCommandContext } from "just-bash/browser";
import type { CommandResult } from "./catalog";
import { isEntry } from "@brianjenkins94/util/env";

// just-bash, stopped, drops what its line had printed. So what a line runs is asked to stop first, by a signal its commands
// find in their environment, and says what it had; the line itself is stopped where they take longer than this.
const GRACE_MS = 1000;

const ASKED = "__stop";

const asking = new Map<string, AbortSignal>();

interface Executed { "stdout": string; "stderr": string; "exitCode": number }

// `run`, given what to add to its line's environment and the signal that stops the line, asked to stop as `signal` aborts.
export async function stoppable<T extends Executed>(signal: AbortSignal | undefined, run: (env: Record<string, string>, signal: AbortSignal | undefined) => Promise<T>): Promise<T> {
	if (signal === undefined) {
		return run({}, undefined);
	}

	const id = crypto.randomUUID();
	const hard = new AbortController();
	const over = new AbortController();

	function asked(): void {
		const waiting = setTimeout(function() {
			hard.abort();
		}, GRACE_MS);

		over.signal.addEventListener("abort", () => {
			clearTimeout(waiting);
		}, { "once": true });
	}

	asking.set(id, signal);

	if (signal.aborted) {
		asked();
	} else {
		signal.addEventListener("abort", asked, { "once": true, "signal": over.signal });
	}

	try {
		return await run({ [ASKED]: id }, hard.signal);
	} finally {
		over.abort();
		asking.delete(id);
	}
}

// A command's context as its own: stopped by either signal, and without the variables the shell keeps for itself.
export function ownContext(ctx: ResolvedCommandContext): ResolvedCommandContext {
	const asked = asking.get(ctx.env.get(ASKED) ?? "");
	const signals = [ctx.signal, asked].filter((signal) => signal !== undefined);
	const isOwn = ([name]: [string, string]): boolean => !["__job", "__jobs", ASKED].includes(name);

	return {
		...ctx,
		"env": new Map([...ctx.env].filter(isOwn)),
		...ctx.exportedEnv === undefined
			? {}
			: { "exportedEnv": Object.fromEntries(Object.entries(ctx.exportedEnv).filter(isOwn)) },
		...signals.length === 0
			? {}
			: { "signal": signals.length === 1
					? signals[0]
					: AbortSignal.any(signals) }
	};
}

const UNITS: Record<string, number> = { "": 1, "s": 1, "m": 60, "h": 3600, "d": 86_400 };

// `shell`, whose timeout keeps what its command printed before it was stopped.
export function keepingTimedOut<T extends Bash>(shell: T): T {
	const { commands } = shell as unknown as { "commands": Map<string, { "execute": (args: string[], ctx: ResolvedCommandContext) => Promise<CommandResult> }> };
	const theirs = commands.get("timeout");

	async function timeout(args: string[], ctx: ResolvedCommandContext): Promise<CommandResult> {
		let at = 0;
		let preserving = false;

		while (args[at]?.startsWith("-") === true) {
			preserving ||= args[at] === "--preserve-status";
			at += ["-k", "-s"].includes(args[at])
				? 2
				: 1;
		}

		const [, amount, unit] = /^(\d+(?:\.\d+)?)([smhd]?)$/u.exec(args[at] ?? "") ?? [];

		if (amount === undefined || args.length === at + 1 || args.includes("--help")) {
			return theirs.execute(args, ctx);
		}

		const ending = new AbortController();
		const timer = Number(amount) === 0
			? undefined
			: setTimeout(function() {
				ending.abort();
			}, Number(amount) * UNITS[unit] * 1000);
		const outer = ownContext(ctx).signal;
		const line = args.slice(at + 1).map((arg) => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");

		try {
			const { stdout, stderr, exitCode } = await stoppable(outer === undefined
				? ending.signal
				: AbortSignal.any([outer, ending.signal]), async (env, signal) => (ctx.execWithInheritedStdin ?? ctx.exec)(`${ASKED}=${env[ASKED]} ${line}`, { "cwd": ctx.cwd, "signal": signal }));

			return {
				"stdout": stdout,
				// (what just-bash says of a line it stopped)
				"stderr": ending.signal.aborted
					? stderr.replace(/bash: execution aborted\n$/u, "")
					: stderr,
				"exitCode": ending.signal.aborted && !preserving
					? 124
					: exitCode
			};
		} finally {
			clearTimeout(timer);
		}
	}

	shell.registerCommand({ "name": "timeout", "execute": timeout });

	return shell;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const module = await import("just-bash");
	// (a program that prints, then runs until it's stopped, and says so)
	const program = module.defineCommand("program", async function(args, given) {
		const ctx = ownContext(given as unknown as ResolvedCommandContext);

		await new Promise<void>(function(resolve) {
			ctx.signal?.addEventListener("abort", () => {
				resolve();
			}, { "once": true });
		});

		return { "stdout": `started ${args.join(" ")}${[...ctx.env.keys()].filter((name) => name.startsWith("__")).join(" ")}\n`, "stderr": "", "exitCode": 130 };
	});
	const shell = keepingTimedOut(new module.Bash({ "customCommands": [program], "defenseInDepth": false }) as unknown as Bash);
	const line = async (typed: string) => {
		const { stdout, stderr, exitCode } = await shell.exec(typed);

		return [exitCode, stdout + stderr];
	};

	// What a program printed before its time ran out is there, through a pipe and a shell of its own too.
	assert.deepEqual(await line("timeout 0.1 program 'a b' | tr a-z A-Z; timeout 0.1 program > said; echo $?; cat said"), [0, "STARTED A B\n124\nstarted \n"]);
	assert.deepEqual(await line("timeout -k 1 0.1s bash -c 'echo first; program' | cat"), [0, "first\nstarted \n"]);

	// One that ends in time is as it was, its input too, and one that doesn't listen is stopped all the same.
	assert.deepEqual(await line("echo in | timeout 5 cat; timeout 5 false"), [1, "in\n"]);
	assert.deepEqual(await line("timeout 0.1 sleep 60"), [124, ""]);
	assert.deepEqual((await line("timeout nonsense"))[0] !== 0, true);
}
