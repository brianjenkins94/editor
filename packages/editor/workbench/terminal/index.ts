/// <reference types="vite/client" />
import type { AskEvent } from "@brianjenkins94/editor-api";
import type { Hub } from "@brianjenkins94/hub";
import type { TerminalProcess } from "@brianjenkins94/monaco-vscode-api/main";
import type { Logger } from "@brianjenkins94/util/logger";
import type { ChildStart, Spawned } from "almostnode/runtime";
import type { Bash } from "just-bash/browser";

import type { Lending } from "../../run/lending";
import type { RunInfo } from "../../shared/runs";
import type { NodeOutput, NodeRunner } from "../programs/node-runner";
import type { CommandFactory, CommandHost } from "./catalog";
import type { Jobs } from "./jobs";
import type { BashSession, SessionState } from "./session";
import { serve } from "@brianjenkins94/hub";
import { log } from "@brianjenkins94/util/logger";
import { sharedStores } from "../../npm/stores";
import { fromBytes } from "./bytes";
import { COMMANDS, STREAMING } from "./catalog";
import { takingEverydayOptions } from "./everyday";
import { createWorkspaceTerminalFs } from "./fs";
import { commandExecuted, commandFinished, commandLine, commandStart, FINISHED, promptStart, workingDirectory } from "./integration";
import { toCommand } from "./invoke";
import { createJobs, withJobs } from "./jobs";
import { execInSession, outputCaptured, statementsOf } from "./session";
import { keepingTimedOut } from "./stopping";

type VscodeApi = typeof import("vscode");

const implementations = import.meta.glob<CommandFactory>(["./commands/*/*.ts", "!./commands/*/command.ts", "!./commands/**/*.test.*"], { "import": "create" });

const BUILTINS = [
	"cd",
	"eval",
	"exit",
	"export",
	"read",
	"set",
	"source",
	"test",
	"type",
	"unset"
];

let completions: string[] = [
	...BUILTINS,
	...COMMANDS.map((command) => command.name)
];

function longestCommonPrefix(items: string[]): string {
	if (items.length === 0) {
		return "";
	}

	let [prefix] = items;

	for (const item of items) {
		while (!item.startsWith(prefix)) {
			prefix = prefix.slice(0, -1);
		}
	}

	return prefix;
}

// The catalog's commands, as just-bash loads them: each made for the host it runs for when a line first reaches it.
function catalogCommands(host: CommandHost) {
	return COMMANDS.map((command) => ({
		"name": command.name,
		"load": async () => toCommand(command, command.notHere === undefined
			? (await implementations[`./commands/${command.name}/${command.name}.ts`]())(host)
			: undefined)
	}));
}

// The shell `host`'s lines run in, whose jobs (a line's &) each run in a shell of their own, of a host like it.
function shellOf(module: typeof import("just-bash/browser"), host: CommandHost): { "shell": Bash; "jobs": Jobs } {
	const fs = createWorkspaceTerminalFs(host.api);
	const made = (its: CommandHost) => keepingTimedOut(takingEverydayOptions(new module.Bash({
		"fs": fs,
		"customCommands": catalogCommands(its)
	}), its));
	const jobs = createJobs(function(output, captured, others) {
		const shell: Bash = withJobs(made({
			...host,
			"writeLive": output.write,
			"typing": () => undefined,
			"screen": undefined,
			"captured": captured,
			"origin": "terminal" in host.origin
				? { ...host.origin, "background": true }
				: host.origin,
			"session": async () => Promise.resolve(shell)
		}), others, output);

		return shell;
	}, host.writeLive, async (path, text) => fs.appendFile(path, text));

	return {
		"shell": withJobs(made(host), jobs),
		"jobs": jobs
	};
}

// (what runs node, once the terminals are served)
let served: NodeRunner | undefined;

const quoted = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;

// A command a program starts, run as the terminal runs it, over the same files and catalog (D-46), in the terminal the
// program is in for the streams it shares with it, else with none to show it in. One that neither the catalog nor just-bash has isn't there, as a machine without it says (ENOENT).
export async function runCommand(api: VscodeApi, hub: Hub, command: string, args: string[], { cwd, env, input, signal, "terminal": [reads, writes, errs] = [false, false, false], lent }: { "terminal"?: ChildStart["terminal"]; "lent": Lending; "cwd": string; "env": Record<string, string | undefined>; "input"?: string; "signal"?: AbortSignal }): Promise<Spawned> {
	const module = await import("just-bash/browser");

	if (!COMMANDS.some((each) => each.name === command) && !module.getCommandNames().includes(command)) {
		return {
			"status": null,
			"stdout": "",
			"stderr": "",
			"error": `spawnSync ${command} ENOENT`,
			"code": "ENOENT"
		};
	}

	sharedStores();

	// (a shell's line may pipe what it runs, or write it to a file)
	const captured = !writes || (command === "sh" && args[0] === "-c" && outputCaptured(args[1] ?? ""));
	const show = (stream: "err" | "out", data: string) => {
		if (data !== "") {
			lent.write?.(stream, data);
		}
	};

	let session: BashSession | undefined;
	// (what its jobs print, after what it printed itself)
	const later = { "out": "", "err": "" };
	const host: CommandHost = {
		"history": {
			"lines": () => [],
			"clear": () => undefined
		},
		"api": api,
		// (a shell's line may name node, which it runs as the terminal's does)
		"runner": served,
		"hub": hub,
		"writeLive": function(stream, data) {
			if (stream === "out"
				? writes
				: errs) {
				show(stream, data);
			} else {
				later[stream] += data;
			}
		},
		"typing": function(type) {
			if (reads) {
				lent.typing?.(type);
			}
		},
		"screen": reads || writes
			? lent.terminal
			: undefined,
		"captured": () => captured,
		"origin": { "other": command },
		"session": async () => Promise.resolve(session)
	};

	const fs = createWorkspaceTerminalFs(api);
	// (where what it prints is written: a redirect writes it as the bytes it is, a pack as a pack and text as UTF-8, which
	// exec's result doesn't say)
	const printed = `/tmp/.spawned-${crypto.randomUUID()}`;

	const { shell, jobs } = shellOf(module, host);

	session = shell;
	await fs.mkdir("/tmp", { "recursive": true });

	const line = [command, ...args].map(quoted).join(" ");
	const result = await session.exec(writes
		? line
		: `${line} > ${quoted(printed)}`, {
		"cwd": cwd,
		"signal": signal,
		"env": Object.fromEntries(Object.entries({ ...env, "PWD": cwd }).filter(([, value]) => value !== undefined)),
		// (with no terminal to read and nothing written to it, one shown in a terminal has its input ended)
		...input === undefined && (reads || !writes)
			? {}
			: { "stdin": input ?? "", "stdinKind": "bytes" }
	});

	// (as spawnSync waits for whoever still holds its output)
	await Promise.all(jobs.list().map(async ({ ended }) => ended));

	if (writes) {
		show("out", result.stdout);
	}

	if (errs) {
		show("err", result.stderr);
	}

	const stdout = await fs.readFileBuffer(printed).catch(() => new Uint8Array());

	await fs.rm(printed, { "force": true });

	return {
		"status": result.exitCode,
		"stdout": fromBytes(stdout) + fromBytes(new TextEncoder().encode(later.out)),
		"stderr": errs
			? later.err
			: result.stderr + later.err,
		"stdoutKind": "bytes"
	};
}

let terminalsOpened = 0;

const TAIL = 8000;

const tails = new Map<number, { "terminal": number; "command"?: string; "open": boolean; "text": string }>();

interface Shell { "input": (data: string) => void; "interrupt": () => void; "running": () => boolean; "listen": (listener: (data: string) => void) => () => void }

const shells = new Map<number, Shell>();

// (what waits for the next terminal to open, to run a line in it)
const opening: ((terminal: number) => void)[] = [];

const ESCAPES = /\u001B(?:\[[^A-Za-z@~]*[A-Za-z@~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\)|[A-Z=>\\^_])/gu;

export function createBashProcess(api: VscodeApi, runner: NodeRunner, hub: Hub, show: (data: string) => void, cwd0: string): TerminalProcess {
	terminalsOpened += 1;

	const terminal = terminalsOpened;
	const tail: { "terminal": number; "open": boolean; "text": string } = { "terminal": terminal, "open": true, "text": "" };
	const listeners = new Set<(data: string) => void>();
	const fire = (data: string): void => {
		tail.text = (tail.text + data.replaceAll(ESCAPES, "").replaceAll("\r\n", "\n")).slice(-TAIL);
		show(data);

		for (const listener of listeners) {
			listener(data);
		}
	};

	tails.set(terminal, tail);
	const state: SessionState = { "cwd": cwd0, "env": {} };
	let line = "";
	let pos = 0;
	let running = false;
	let inEscape = false;
	let esc = "";
	const history: string[] = [];
	let histIndex = 0;
	let draft = "";
	let controller: AbortController | undefined;
	let stdinBuffer = "";
	// (what's typed while a command that reads nothing runs, for the prompt after it)
	let ahead = "";
	// (what types to the program this terminal runs, while one is)
	let typing: ((typed: string | null) => void) | undefined;
	// (its size, until VS Code says it, and what tells the program a new one)
	let size = { "columns": 80, "rows": 24 };
	let resize: ((its: typeof size) => void) | undefined;
	// (whether each key is the program's, Ctrl-C too, for it to show or not)
	let raw = false;

	const write = (text: string): void => {
		fire(text.replace(/\r?\n/gu, "\r\n"));
	};

	let captured = false;

	const writeLive: NodeOutput = (stream, data) => {
		const text = data.replace(/\r?\n/gu, "\r\n");

		fire(stream === "err"
			? `[31m${text}[0m`
			: text);
	};

	let jobs: Jobs | undefined;
	let sessionPromise: Promise<BashSession> | undefined;
	const getSession = (): Promise<BashSession> => {
		sessionPromise ??= import("just-bash/browser").then((module) => {
			const host: CommandHost = {
				"history": {
					"lines": () => [...history],
					"clear": () => {
						history.length = 0;
						histIndex = 0;
					}
				},
				"api": api,
				"runner": runner,
				"hub": hub,
				"writeLive": writeLive,
				"typing": function(type) {
					const early = ahead;

					typing = type;
					ahead = "";
					feedRunning(early);
				},
				"screen": {
					"size": () => size,
					"resizing": function(its) {
						resize = its;
					},
					"raw": function(mode) {
						raw = mode;

						if (raw && stdinBuffer !== "") {
							typing?.(stdinBuffer);
							stdinBuffer = "";
						}
					},
					// (typed ahead, it's the next program's, or the prompt's)
					"unread": function(typed) {
						ahead = typed + stdinBuffer + ahead;
						stdinBuffer = "";
					}
				},
				"captured": () => captured,
				"origin": { "terminal": terminal },
				"session": getSession
			};
			const theirs = new Set(module.getCommandNames());

			completions = [
				...new Set([
					...BUILTINS,
					...theirs,
					...COMMANDS.map((command) => command.name)
				])
			];

			// (the /tmp its commands share with the programs they run)
			sharedStores();

			const made = shellOf(module, host);

			({ jobs } = made);

			return made.shell;
		});

		return sessionPromise;
	};

	const prompt = (): void => {
		fire(`\r\n${workingDirectory(state.cwd)}${promptStart()}[1;36m${state.cwd}[0m $ ${commandStart()}`);
	};

	const runLine = async (command: string): Promise<void> => {
		const abort = new AbortController();
		const { signal } = abort;

		running = true;
		controller = abort;
		const runs = command.trim() !== "";
		let exitCode = 0;

		if (runs) {
			fire(commandLine(command) + commandExecuted());
		}

		try {
			const session = await getSession();
			let fresh = true;
			const show = (result: { "stdout": string; "stderr": string }): void => {
				const blocks: string[] = [];

				if (result.stdout !== "") {
					blocks.push(result.stdout.replace(/\n$/u, ""));
				}

				if (result.stderr !== "") {
					blocks.push(`[31m${result.stderr.replace(/\n$/u, "")}[0m`);
				}

				if (blocks.length > 0 && !signal.aborted) {
					write((fresh ? "" : "\n") + blocks.join("\n"));
					fresh = false;
				}
			};

			const statements = statementsOf(command, STREAMING) ?? [
				{ "text": command, "then": "" as const }
			];

			for (let index = 0; index < statements.length && !signal.aborted; index += 1) {
				const joined = statements[index - 1]?.then;
				const skipped = (joined === "&&" && exitCode !== 0) || (joined === "||" && exitCode === 0);

				if (!skipped) {
					if (!fresh) {
						write("\n");
						fresh = true;
					}

					captured = outputCaptured(statements[index].text);

					const result = await execInSession(session, state, statements[index].text, signal);

					({ exitCode } = result);
					show(result);
				}
			}
		} catch (error) {
			exitCode = 1;

			if (!signal.aborted) {
				write(`[31m${error instanceof Error
					? error.message
					: String(error)}[0m`);
			}
		} finally {
			running = false;
			controller = undefined;
			typing = undefined;
			line = "";
			pos = 0;
			fire(runs
				? commandFinished(signal.aborted ? 130 : exitCode)
				: commandFinished());
			prompt();

			// (and the end of a line its program never took)
			const typed = stdinBuffer + ahead;

			stdinBuffer = "";
			ahead = "";
			input(typed);
		}
	};

	const interrupt = (): void => {
		fire("^C\r\n");
		stdinBuffer = "";
		ahead = "";
		controller?.abort();
	};

	const feedRunning = (data: string): void => {
		if (raw && typing !== undefined) {
			typing(data);

			return;
		}

		for (const character of data) {
			const code = character.charCodeAt(0);

			if (code === 0x03) {
				interrupt();

				return;
			}

			if (typing === undefined) {
				ahead += character;
			} else if (code === 0x0D || code === 0x0A) {
				fire("\r\n");
				typing(`${stdinBuffer}\n`);
				stdinBuffer = "";
			} else if (code === 0x7F || code === 0x08) {
				if (stdinBuffer !== "") {
					stdinBuffer = stdinBuffer.slice(0, -1);
					fire("\b \b");
				}
			} else if (code === 0x04) {
				if (stdinBuffer === "") {
					typing(null);
				} else {
					typing(stdinBuffer);
					stdinBuffer = "";
				}
			} else if (code >= 0x20 || code === 0x09) {
				fire(character);
				stdinBuffer += character;
			}
		}
	};

	const setLine = (next: string): void => {
		fire("\b".repeat(pos) + "\x1B[0K" + next);
		line = next;
		pos = next.length;
	};

	const insert = (chars: string): void => {
		const tail = line.slice(pos);

		line = line.slice(0, pos) + chars + tail;
		fire(chars + tail + "\b".repeat(tail.length));
		pos += chars.length;
	};

	const backspace = (): void => {
		if (pos === 0) {
			return;
		}

		const tail = line.slice(pos);

		line = line.slice(0, pos - 1) + tail;
		pos -= 1;
		fire("\b" + tail + " " + "\b".repeat(tail.length + 1));
	};

	const deleteAt = (): void => {
		if (pos >= line.length) {
			return;
		}

		const tail = line.slice(pos + 1);

		line = line.slice(0, pos) + tail;
		fire(tail + " " + "\b".repeat(tail.length + 1));
	};

	const moveLeft = (): void => {
		if (pos > 0) {
			pos -= 1;
			fire("\b");
		}
	};

	const moveRight = (): void => {
		if (pos < line.length) {
			fire("\x1B[C");
			pos += 1;
		}
	};

	const moveHome = (): void => {
		if (pos > 0) {
			fire("\b".repeat(pos));
			pos = 0;
		}
	};

	const moveEnd = (): void => {
		if (pos < line.length) {
			fire("\x1B[C".repeat(line.length - pos));
			pos = line.length;
		}
	};

	const historyPrev = (): void => {
		if (histIndex === 0) {
			return;
		}

		if (histIndex === history.length) {
			draft = line;
		}

		histIndex -= 1;
		setLine(history[histIndex]);
	};

	const historyNext = (): void => {
		if (histIndex >= history.length) {
			return;
		}

		histIndex += 1;
		setLine(histIndex === history.length
			? draft
			: history[histIndex]);
	};

	const resolveDir = (part: string): string => {
		const raw = part.startsWith("/")
			? part
			: state.cwd.replace(/\/+$/u, "") + "/" + part;
		const segments: string[] = [];

		for (const segment of raw.split("/")) {
			if (segment === "..") {
				segments.pop();
			} else if (segment !== "" && segment !== ".") {
				segments.push(segment);
			}
		}

		return "/" + segments.join("/");
	};

	const complete = async (): Promise<void> => {
		if (running || pos !== line.length) {
			return;
		}

		const token = line.slice(line.lastIndexOf(" ") + 1);
		const before = line.slice(0, line.length - token.length);
		const isCommand = before.trim() === "" && !token.includes("/");

		const slash = token.lastIndexOf("/");
		const dirPrefix = isCommand || slash === -1
			? ""
			: token.slice(0, slash + 1);
		const base = isCommand || slash === -1
			? token
			: token.slice(slash + 1);

		const matches: string[] = [];
		const isDir = new Map<string, boolean>();

		if (isCommand) {
			await getSession();
			matches.push(...completions.filter((name) => name.startsWith(base)));
		} else {
			try {
				for (const [name, type] of await api.workspace.fs.readDirectory(api.Uri.file(resolveDir(dirPrefix)))) {
					if (name.startsWith(base)) {
						matches.push(name);
						isDir.set(name, (type & 2) === 2);
					}
				}
			} catch {
				return;
			}
		}

		matches.sort((left, right) => left.localeCompare(right));

		if (matches.length === 0) {
			fire("\x07");

			return;
		}

		if (matches.length === 1) {
			const [only] = matches;
			const suffix = !isCommand && isDir.get(only) === true
				? "/"
				: " ";

			setLine(before + dirPrefix + only + suffix);

			return;
		}

		const prefix = longestCommonPrefix(matches);

		if (prefix.length > base.length) {
			setLine(before + dirPrefix + prefix);

			return;
		}

		fire("\r\n" + matches.map((name) => (isCommand || isDir.get(name) !== true
			? name
			: name + "/")).join("  "));
		prompt();
		fire(line);
	};

	const handleEscape = (seq: string): void => {
		switch (seq) {
			case "[A":
			case "OA": {
				historyPrev();
				break;
			}

			case "[B":
			case "OB": {
				historyNext();
				break;
			}

			case "[C":
			case "OC": {
				moveRight();
				break;
			}

			case "[D":
			case "OD": {
				moveLeft();
				break;
			}

			case "[H":
			case "OH":
			case "[1~":
			case "[7~": {
				moveHome();
				break;
			}

			case "[F":
			case "OF":
			case "[4~":
			case "[8~": {
				moveEnd();
				break;
			}

			case "[3~": {
				deleteAt();
				break;
			}

			default: break;
		}
	};

	const feedEscape = (character: string, code: number): void => {
		esc += character;

		if (esc.length >= 2 && code >= 0x40 && code <= 0x7E) {
			inEscape = false;
			handleEscape(esc);
			esc = "";
		} else if (esc.length === 1 && esc !== "[" && esc !== "O") {
			inEscape = false;
			esc = "";
		}
	};

	const input = (data: string): void => {
		if (running) {
			feedRunning(data);

			return;
		}

		for (const [index, character] of [...data].entries()) {
			const code = character.charCodeAt(0);

			if (inEscape) {
				feedEscape(character, code);
			} else if (code === 0x1B) {
				inEscape = true;
				esc = "";
			} else if (code === 0x0D || code === 0x0A) {
				fire("\r\n");

				const command = line;

				if (command.trim() !== "" && history[history.length - 1] !== command) {
					history.push(command);
				}

				histIndex = history.length;
				draft = "";
				void runLine(command);
				// (the lines after it, as when several are pasted)
				input([...data].slice(index + 1).join(""));

				return;
			} else if (code === 0x7F || code === 0x08) {
				backspace();
			} else if (code === 0x03) {
				fire("^C" + commandFinished());
				line = "";
				pos = 0;
				histIndex = history.length;
				prompt();
			} else if (code === 0x01) {
				moveHome();
			} else if (code === 0x05) {
				moveEnd();
			} else if (code === 0x09) {
				void complete();
			} else if (code >= 0x20) {
				insert(character);
			}
		}
	};

	const start = (): void => {
		void getSession();

		fire("[1mjust-bash[0m — an in-browser shell on the workspace filesystem\r\n");
		prompt();
		opening.shift()?.(terminal);
	};

	shells.set(terminal, {
		"input": input,
		"interrupt": interrupt,
		"running": () => running,
		"listen": function(listener) {
			listeners.add(listener);

			return () => {
				listeners.delete(listener);
			};
		}
	});

	return {
		"start": start,
		"input": input,
		"resize": function(columns, rows) {
			size = { "columns": columns, "rows": rows };
			resize?.(size);
		},
		"shutdown": () => {
			tail.open = false;
			shells.delete(terminal);
			controller?.abort();
			jobs?.stopAll();
		}
	};
}

function runIn(shell: Shell, line: string, signal: AbortSignal): Promise<{ "exitCode": number; "output": string }> {
	return new Promise(function(resolve, reject) {
		const finishing = new AbortController();
		let seen = "";
		const stop = shell.listen(function(data) {
			seen += data;

			const finished = FINISHED.exec(seen);

			if (finished !== null) {
				stop();
				finishing.abort();

				const from = seen.indexOf(commandExecuted()) + commandExecuted().length;

				resolve({
					"exitCode": Number(finished.groups["code"]),
					"output": seen.slice(from, finished.index).replaceAll(ESCAPES, "").replaceAll("\r\n", "\n")
				});
			}
		});

		signal.addEventListener("abort", function() {
			stop();
			shell.interrupt();
			reject(new Error("The line was stopped.", { "cause": signal.reason }));
		}, { "once": true, "signal": finishing.signal });
		shell.input(line + "\r");
	});
}

const SERVED_MS = 5000;

const SHOWN_MS = 1000;

const SHOWN_LINES = 20;

export function serveTerminals(api: VscodeApi, runner: NodeRunner, hub: Hub, parent: Logger = log): void {
	served = runner;
	serve(hub, "terminal.run", async (args, { signal, progress }) => {
		const { line, terminal } = args as { "line": string; "terminal"?: number };

		using span = parent.span("editor.workbench.terminal.run", { "op": line });

		if (/[\r\n]/u.test(line)) {
			throw new Error("A line can't hold a line break: join its commands with && or ;.");
		}

		const number = terminal ?? await new Promise<number>(function(resolve, reject) {
			opening.push(resolve);
			api.commands.executeCommand("workbench.action.terminal.new").then(undefined, reject);
		});
		const shell = shells.get(number);

		if (shell === undefined) {
			throw new Error(`Terminal ${number} isn't open.`);
		}

		if (shell.running()) {
			throw new Error(`Terminal ${number} is running something: stop it, or leave out terminal for a new one.`);
		}

		// (or until a run the line started stops at a call the policy hasn't decided: it waits in the Margin for a person,
		// as script_run's does, and the answer says what it asks)
		const asked = Promise.withResolvers<{ "asking": AskEvent; "session": string }>();
		const listening = api.debug.onDidReceiveDebugSessionCustomEvent(function({ session, event, body }) {
			const run = runner.runs.list().find((each) => each.id === session.configuration["__run"]);

			if (event === "ask" && run !== undefined && "terminal" in run.origin && run.origin.terminal === number) {
				asked.resolve({ "asking": body as AskEvent, "session": session.id });
			}
		});
		// (or until a run the line started has served for SERVED_MS: a server doesn't end, and one a program starts for
		// itself, as a test does, is gone by then)
		const served = Promise.withResolvers<{ "serving": RunInfo }>();
		const serving = (): RunInfo | undefined => runner.runs.list().find((each) => each.state === "running" && each.served === true && "terminal" in each.origin && each.origin.background !== true && each.origin.terminal === number);
		const unfollow = runner.runs.onChange(function() {
			const began = serving();

			if (began !== undefined) {
				setTimeout(function() {
					const still = serving();

					if (still?.id === began.id) {
						served.resolve({ "serving": still });
					}
				}, SERVED_MS);
			}
		});

		// (how it's going, for a caller that listens: the end of what the terminal shows, as it changes)
		const endOf = (): string => (tails.get(number)?.text ?? "").split("\n").slice(-SHOWN_LINES).join("\n").replaceAll(ESCAPES, "");
		let shown = endOf();
		const showing = setInterval(function() {
			const end = endOf();

			if (end !== shown) {
				shown = end;
				progress(`terminal ${String(number)}:\n${end}`);
			}
		}, SHOWN_MS);

		progress(`terminal ${String(number)}`);

		try {
			const answer = await Promise.race([
				runIn(shell, line, signal),
				asked.promise,
				served.promise
			]);

			if ("serving" in answer) {
				const { id, title, port } = answer.serving;

				span.end({ "terminal": number, "port": port });

				return {
					"terminal": number,
					"output": tails.get(number)?.text.split("\n").slice(-50).join("\n").replaceAll(ESCAPES, ""),
					"serving": { "run": id, "title": title, "port": port }
				};
			}

			if ("asking" in answer) {
				const { capability, callee, resource, "line": at, file } = answer.asking;

				span.end({ "terminal": number, "asking": capability });

				return {
					"terminal": number,
					"output": tails.get(number)?.text.split("\n").slice(-50).join("\n").replaceAll(ESCAPES, ""),
					"asking": {
						"capability": capability,
						"callee": callee,
						"resource": resource,
						"file": file,
						"line": at + 1,
						"session": answer.session,
						"answer": "in the Margin, on its line"
					}
				};
			}

			span.end({ "terminal": number, "exitCode": answer.exitCode });

			return { "terminal": number, "exitCode": answer.exitCode, "output": answer.output };
		} finally {
			clearInterval(showing);
			listening.dispose();
			unfollow();
		}
	});
	serve(hub, "terminal.state", (args) => {
		const { terminal, lines = 50 } = (args ?? {}) as { "terminal"?: number; "lines"?: number };
		const runs = runner.runs.list();

		return [
			...tails.values()
		].filter((each) => terminal === undefined || each.terminal === terminal).map((each) => ({
			"terminal": each.terminal,
			"open": each.open,
			...each.command === undefined
				? {}
				: { "command": each.command },
			"output": each.text.split("\n").slice(-Math.max(1, lines)).join("\n"),
			"runs": runs.filter((run) => "terminal" in run.origin && run.origin.terminal === each.terminal).map((run) => ({ "id": run.id, "title": run.title, "state": run.state }))
		}));
	});
}
