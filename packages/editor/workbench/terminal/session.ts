import { isEntry } from "@brianjenkins94/util/env";

export interface BashSession {
	"exec": (commandLine: string, options: { "cwd": string; "env": Record<string, string>; "signal"?: AbortSignal; "stdin"?: string; "stdinKind"?: "bytes" }) => Promise<{ "stdout": string; "stderr": string; "exitCode": number; "env": Record<string, string> }>;
}

export interface SessionState {
	"cwd": string;
	"env": Record<string, string>;
	"status"?: number;
}

const RS = "\u001E";
const PROBE = `\n__jbrc=$?\nprintf '${RS}%s${RS}%s${RS}' "$PWD" "$__jbrc"`;
const PROBE_RE = new RegExp(`${RS}([^${RS}]*)${RS}([^${RS}]*)${RS}$`, "u");

export async function execInSession(session: BashSession, state: SessionState, input: string, signal?: AbortSignal): Promise<{ "stdout": string; "stderr": string; "exitCode": number }> {
	const status = state.status === undefined || state.status === 0
		? ""
		: `(exit ${state.status})\n`;
	const result = adoptResult(state, await session.exec(status + input + PROBE, {
		"cwd": state.cwd,
		"env": { ...state.env, "PWD": state.cwd },
		...signal === undefined
			? {}
			: { "signal": signal }
	}));

	state.status = result.exitCode;

	return result;
}

function adoptResult(state: SessionState, result: Awaited<ReturnType<BashSession["exec"]>>): { "stdout": string; "stderr": string; "exitCode": number } {
	let { stdout } = result;
	const match = PROBE_RE.exec(stdout);

	if (match !== null) {
		state.cwd = match[1] === ""
			? state.cwd
			: match[1];
		stdout = stdout.slice(0, match.index);
	}

	state.env = result.env;

	return {
		"stdout": stdout,
		"stderr": result.stderr,
		"exitCode": match === null
			? result.exitCode
			: Number(match[2])
	};
}

function namesStreaming(input: string, streaming: ReadonlySet<string>): boolean {
	return input.split(/[\s;&|]+/u).some((word) => streaming.has(word));
}

// Each index of `text` outside quotes and escapes, to `each`, which may stop the scan or skip characters after it: whether
// it was stopped, or ended in a quote left open or with every quote closed.
function scanUnquoted(text: string, each: (index: number) => "stop" | number | undefined): "stopped" | "open" | "closed" {
	let quote: "'" | "\"" | undefined;

	for (let index = 0; index < text.length; index += 1) {
		const character = text[index];

		if (quote !== undefined) {
			if (character === "\\" && quote === "\"") {
				index += 1;
			} else if (character === quote) {
				quote = undefined;
			}
		} else if (character === "\\") {
			index += 1;
		} else if (character === "'" || character === "\"") {
			quote = character;
		} else {
			const said = each(index);

			if (said === "stop") {
				return "stopped";
			}

			index += said ?? 0;
		}
	}

	return quote === undefined
		? "closed"
		: "open";
}

export function outputCaptured(statement: string): boolean {
	return scanUnquoted(statement, function(index) {
		const character = statement[index];
		const before = statement[index - 1];
		const piped = character === "|" && statement[index + 1] !== "|" && before !== "|";
		const redirected = character === ">" && before !== ">" && (before === undefined || !/\d/u.test(before) || before === "1") && statement[index + 1] !== "&";

		return piped || redirected
			? "stop"
			: undefined;
	}) === "stopped";
}

const WHOLE = new Set([
	"if",
	"then",
	"elif",
	"else",
	"fi",
	"for",
	"while",
	"until",
	"do",
	"done",
	"case",
	"esac",
	"select",
	"function",
	"time",
	"exit",
	"return",
	"exec",
	"trap",
	"set",
	"shopt",
	"source",
	".",
	"eval"
]);

export type Then = ";" | "&&" | "||" | "";

function runsWhole(input: string, index: number): boolean {
	const character = input[index];
	const next = input[index + 1];

	return "(){}`".includes(character) || (character === "<" && next === "<");
}

const startsJob = (input: string, index: number): boolean => input[index] === "&" && input[index + 1] !== "&" && input[index + 1] !== ">" && input[index - 1] !== ">" && input[index - 1] !== "<" && input[index - 1] !== "|";

function joinerAt(input: string, index: number): Then | undefined {
	const character = input[index];
	const next = input[index + 1];

	if (character === ";" || character === "\n") {
		return ";";
	}

	if (character === "&" && next === "&") {
		return "&&";
	}

	return character === "|" && next === "|"
		? "||"
		: undefined;
}

export function statementsOf(input: string, streaming: ReadonlySet<string>): { "text": string; "then": Then }[] | undefined {
	if (!namesStreaming(input, streaming)) {
		return undefined;
	}

	const statements: { "text": string; "then": Then }[] = [];
	let start = 0;
	// (where the list of statements joined by && and || began)
	let list = { "at": 0, "count": 0 };

	const ended = scanUnquoted(input, function(index) {
		if (runsWhole(input, index)) {
			return "stop";
		}

		// (what an & puts in the background is the whole list before it)
		if (startsJob(input, index)) {
			statements.splice(list.count, statements.length, {
				"text": input.slice(list.at, index + 1),
				"then": ";"
			});
			start = index + 1;
			list = { "at": start, "count": statements.length };

			return undefined;
		}

		const then = joinerAt(input, index);

		if (then === undefined) {
			return undefined;
		}

		statements.push({
			"text": input.slice(start, index),
			"then": then
		});
		start = index + then.length;

		if (then === ";") {
			list = { "at": start, "count": statements.length };
		}

		return then.length - 1;
	});

	if (ended !== "closed") {
		return undefined;
	}

	statements.push({
		"text": input.slice(start),
		"then": ""
	});

	const kept = statements.filter((statement) => statement.text.trim() !== "");

	if (kept.length < 2 || kept.some((statement) => WHOLE.has(statement.text.trim().split(/\s+/u)[0]))) {
		return undefined;
	}

	kept[kept.length - 1].then = "";

	return kept;
}

// A script's line, with the commands of the packages it depends on, which npm has on a script's PATH: a command the shell
// doesn't know is npx's to find.
export function withPackages(line: string): string {
	const commands = new Set(line.split(/&&|\|\||[;|&\n(){}]/u).map((statement) => /^\s*(?:\w+=\S*\s+)*([a-z][\w.-]*)(?:\s|$)/iu.exec(statement)?.[1]).filter((command) => command !== undefined));

	return [...commands].map((command) => `type ${command} >/dev/null 2>&1 || ${command}() { npx ${command} "$@"; }\n`).join("") + line;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { Bash, defineCommand } = await import("just-bash");

	// (a command that runs until Ctrl-C, as vite does, then exits 130)
	const waiter = defineCommand("waiter", async function(_, context) {
		await new Promise<void>(function(resolve) {
			context.signal?.addEventListener("abort", () => {
				resolve();
			}, { "once": true });
		});

		return { "stdout": "", "stderr": "", "exitCode": 130 };
	});

	async function session() {
		const bash = new Bash({
			"customCommands": [waiter]
		});

		await bash.exec("mkdir -p /workspace/games/netsim", { "cwd": "/" });

		return {
			"bash": bash,
			"state": { "cwd": "/workspace", "env": {} }
		};
	}

	async function interrupted(bash: BashSession, state: SessionState, line: string) {
		const controller = new AbortController();

		setTimeout(() => {
			controller.abort();
		}, 50);

		return execInSession(bash, state, line, controller.signal);
	}

	// A line runs as bash runs it, and a cd and an export stick from one line to the next.
	const { bash, state } = await session();
	const cd = await execInSession(bash, state, "cd games/netsim && export GAME=netsim");

	assert.deepEqual([cd.stdout, cd.exitCode, state.cwd], ["", 0, "/workspace/games/netsim"]);
	assert.deepEqual(await execInSession(bash, state, "pwd; echo $GAME | tr a-z A-Z; false"), { "stdout": "/workspace/games/netsim\nNETSIM\n", "stderr": "", "exitCode": 1 });

	// A script's command the shell doesn't know is its packages', as npm finds it, and one it knows is its own.
	const scripts = new Bash({
		"customCommands": [
			defineCommand("npx", async (args) => ({ "stdout": `npx ${args.join("|")}\n`, "stderr": "", "exitCode": 1 }))
		]
	});

	assert.deepEqual(await Promise.all([
		"util-lint --fix 'a b'",
		"cd / && pwd; CI=true tsc -p . || echo failed"
	].map(async (line) => (await scripts.exec(withPackages(line))).stdout)), ["npx util-lint|--fix|a b\n", "/\nnpx tsc|-p|.\nfailed\n"]);

	// What an & puts in the background is the list it ends, and what follows is a statement of its own.
	assert.deepEqual(statementsOf("cd a && node b 2>&1 & sleep 1; node c && echo '&'", new Set(["node"])), [
		{ "text": "cd a && node b 2>&1 &", "then": ";" },
		{ "text": " sleep 1", "then": ";" },
		{ "text": " node c ", "then": "&&" },
		{ "text": " echo '&'", "then": "" }
	]);

	// After a Ctrl-C, the next line runs where the session was, and a cd in the line that was stopped never took.
	const stopped = await session();

	await interrupted(stopped.bash, stopped.state, "cd games/netsim && waiter");
	assert.equal(stopped.state.cwd, "/workspace");
	assert.equal((await execInSession(stopped.bash, stopped.state, "echo \"$PWD\"")).stdout, "/workspace\n");
}
