import type { Hub } from "@brianjenkins94/hub";
import type { ChildSaid, ChildStart, Spawned } from "almostnode/runtime";
import type * as vscodeApi from "vscode";
import type { Lending } from "./lending";
import type { Childing, ChildHeard } from "./worker";
import { failureText } from "@brianjenkins94/editor-api/failures";
import * as fs from "@brianjenkins94/util/fs";
import { EVAL_DIR, evaluated } from "../shared/evaluated";
import { unspawned } from "./host/serve";
import { terminalOf } from "./lending";
import { exitOf, runInSession } from "./session";

// Node's flags before the file that take a value, as `--import x` or `--import=x`.
const VALUED = new Set(["--import", "--test-reporter", "--test-reporter-destination"]);

// Node's flags a run does already: a test file's ends when its tests do.
const ACCEPTED = new Set(["--test-force-exit"]);

// Node's flags that give code to run in place of a file, or say it's an ES module.
const EVALUATING = new Set([
	"-e",
	"--eval",
	"-p",
	"--print",
	"--input-type"
]);

interface Flags {
	"imports": string[];
	"execArgv": string[];
	"test": boolean;
	"code"?: string;
	"print": boolean;
	"module": boolean;
}

// What node's flags before its file say: what it imports (--import), whether it runs test files (--test), what the
// run's node:test reads (--test-reporter and its destination), and code it runs in place of a file (-e, -p and
// --input-type, or its version, for -v); then the rest. Another flag isn't yet.
function flagsOf(args: string[]): Flags & { "rest": string[] } | undefined {
	const flags: Flags = {
		"imports": [],
		"execArgv": [],
		"test": false,
		"print": false,
		"module": false
	};
	let at = 0;

	for (; at < args.length && args[at].startsWith("-"); at += 1) {
		const equals = args[at].indexOf("=");
		const flag = equals === -1
			? args[at]
			: args[at].slice(0, equals);

		if (args[at] === "-v" || args[at] === "--version") {
			flags.code = "process.version";
			flags.print = true;
		} else if (flag === "--test" && equals === -1) {
			flags.test = true;
		} else if (EVALUATING.has(flag) && (equals !== -1 || at + 1 < args.length)) {
			const value = equals === -1
				? args[at += 1]
				: args[at].slice(equals + 1);

			if (flag === "--input-type") {
				flags.module = value === "module";
			} else {
				flags.code = value;
				flags.print = flag === "-p" || flag === "--print";
			}
		} else if (VALUED.has(flag) && (equals !== -1 || at + 1 < args.length)) {
			const value = equals === -1
				? args[at += 1]
				: args[at].slice(equals + 1);

			if (flag === "--import") {
				flags.imports.push(value);
			} else {
				flags.execArgv.push(`${flag}=${value}`);
			}
		} else if (!ACCEPTED.has(args[at])) {
			return undefined;
		}
	}

	return {
		...flags,
		"rest": args.slice(at)
	};
}

// What a child has beside its command: where what it prints goes as it's printed, what's typed to it, what's sent to it on
// its channel if it has one, the terminal it has of its parent's, and what stops it.
interface Beside { "terminal"?: Lending["terminal"]; "heard": (said: ChildSaid) => void; "typing": (type: (typed: string | null) => void) => void; "sending"?: (send: (message: { "channeled": unknown } | { "unchanneled": true }) => void) => void; "stopped": Promise<void> }

// node, as a program runs it: a run of its own, in a debug session as the terminal's node is (D-13), stopped with the
// program that ran it. With --test, each file named is a run, one after another, as the terminal's `node --test` runs
// them, and it exits 1 if one did; finding them, from a glob or none named, isn't yet. Code given with -e or -p runs as a
// file, as the terminal's node -e runs it, and what follows is its arguments.
async function node(vscode: typeof vscodeApi, { args, cwd, env = {} }: ChildStart, { heard, typing, terminal, sending, stopped }: Beside): Promise<Spawned> {
	const flags = flagsOf(args);

	if (flags === undefined || (flags.rest.length === 0 && flags.code === undefined) || (flags.test && flags.rest.some((file) => /[*?]/u.test(file)))) {
		return unspawned("Not yet implemented.");
	}

	const scratch = flags.code === undefined
		? undefined
		: evaluated(flags.code, flags.print, flags.module);
	// (each file run, and the program's arguments: none for tests)
	let files = flags.test
		? flags.rest
		: flags.rest.slice(0, 1);
	let given = flags.test
		? []
		: flags.rest.slice(1);

	if (scratch !== undefined) {
		files = [scratch.path];
		given = flags.rest;
	}

	let status = 0;

	try {
		if (scratch !== undefined) {
			await fs.mkdir(EVAL_DIR, { "recursive": true });
			await fs.writeFile(scratch.path, scratch.text);
		}

		for (const file of files) {
			const result = await runInSession(vscode, new URL(file, `file://${cwd}/`).pathname, {
				"title": "node",
				"running": {
					"args": given,
					"imports": flags.imports,
					"execArgv": flags.execArgv,
					// (what it was given, as Node's child_process passes it: a variable set to undefined is left out)
					"env": Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined)),
					"cwd": cwd,
					"typing": typing,
					"terminal": terminal,
					"channel": sending === undefined
						? undefined
						: {
								"sending": sending,
								"heard": function(message) {
									heard("channeled" in message
										? { "message": message.channeled }
										: { "disconnected": true });
								}
							},
					"log": function(line) {
						heard({ "stream": "out", "data": line + "\n" });
					},
					"write": function(stream, data) {
						heard({ "stream": stream, "data": data });
					},
					"stopped": stopped
				}
			}, {
				"noDebug": true,
				"quiet": true
			});

			if (result !== undefined && "error" in result) {
				heard({ "stream": "err", "data": String(result.error) + "\n" });
			}

			status ||= exitOf(result);
		}

		return { "status": status, "stdout": "", "stderr": "" };
	} catch (error) {
		return unspawned(failureText(error));
	} finally {
		if (scratch !== undefined) {
			await fs.rm(scratch.path, { "force": true }).catch(() => undefined);
		}
	}
}

// Another command runs as the terminal runs it (D-46), given its whole input as it starts.
async function command(vscode: typeof vscodeApi, hub: Hub, { command, args, cwd, env, input, terminal }: ChildStart, stopped: Promise<void>, lent: Lending): Promise<Spawned> {
	// (the terminal's module, loaded as a program first starts a command: it's Vite's, which this module's tests aren't)
	const { runCommand } = await import("../workbench/terminal");
	const controller = new AbortController();

	void stopped.then(function() {
		controller.abort();
	});

	return runCommand(vscode, hub, command, args, { "cwd": cwd, "env": env, "input": input, "signal": controller.signal, "terminal": terminal, "lent": lent });
}

// (its input is bytes, a character each)
function textOf(input: string, decoder = new TextDecoder()): string {
	return decoder.decode(Uint8Array.from(input, (character) => character.charCodeAt(0)), { "stream": true });
}

// (what it prints to its parent's terminal goes there, and the rest to `heard`)
function shown(terminal: ChildStart["terminal"], { write }: Lending, heard: Beside["heard"]): Beside["heard"] {
	return function(said) {
		if ("stream" in said && terminal?.[said.stream === "out" ? 1 : 2] === true) {
			write?.(said.stream, said.data);
		} else {
			heard(said);
		}
	};
}

// What a command came to that the program waited for, with all it printed but to its terminal.
export async function spawned(vscode: typeof vscodeApi, hub: Hub, starting: ChildStart, stopped: Promise<void>, lent: Lending): Promise<Spawned> {
	const { terminal } = starting;

	if (starting.command !== "node") {
		return command(vscode, hub, starting, stopped, lent);
	}

	const printed = { "out": "", "err": "" };
	const ended = await node(vscode, starting, {
		"heard": shown(terminal, lent, function(said) {
			if ("stream" in said) {
				printed[said.stream] += said.data;
			}
		}),
		"terminal": terminal && terminalOf(lent, terminal),
		"typing": function(type) {
			if (terminal?.[0] === true) {
				lent.typing?.(type);

				return;
			}

			if (starting.input !== undefined) {
				type(textOf(starting.input));
			}

			type(null);
		},
		"stopped": stopped
	});

	return { ...ended, "stdout": printed.out, "stderr": printed.err };
}

// How long a command that isn't node waits to be written to before it runs without input, as git status is run: it's given
// its input whole, so one that's written to waits for the end of it.
const INPUT_MS = 20;

interface Going { "typed": (typed: string | null) => void; "sent": (message: { "channeled": unknown } | { "unchanneled": true }) => void; "kill": () => void }

// The children a run has beside it, each stopped as the run ends, if it's still going.
export function childrenOf(vscode: typeof vscodeApi, hub: Hub, lend: () => { "its": Lending; "back": () => void }, say: (heard: ChildHeard) => void): { "said": (childing: Childing) => void; "stop": () => void } {
	const children = new Map<number, Going>();

	// (what's said before what hears it is there waits for it)
	function waiting<T>(): { "say": (said: T) => void; "hearing": (hears: (said: T) => void) => void } {
		const early: T[] = [];
		let hears: ((said: T) => void) | undefined;

		return {
			"say": function(said) {
				if (hears === undefined) {
					early.push(said);
				} else {
					hears(said);
				}
			},
			"hearing": function(given) {
				hears = given;
				early.splice(0).forEach((said) => {
					given(said);
				});
			}
		};
	}

	function inputOf(typing: (type: (typed: string | null) => void) => void): Promise<string | undefined> {
		return new Promise(function(resolve) {
			let input: string | undefined;
			const timer = setTimeout(resolve, INPUT_MS, undefined);

			typing(function(typed) {
				clearTimeout(timer);

				if (typed === null) {
					resolve(input);
				} else {
					input = (input ?? "") + typed;
				}
			});
		});
	}

	async function start(child: number, starting: ChildStart): Promise<void> {
		const typed = waiting<string | null>();
		const sent = waiting<{ "channeled": unknown } | { "unchanneled": true }>();
		const { "promise": stopped, "resolve": kill } = Promise.withResolvers<void>();
		const heard = (said: ChildSaid) => {
			say({ "child": child, "heard": said });
		};

		children.set(child, { "typed": typed.say, "sent": sent.say, "kill": kill });

		const decoder = new TextDecoder();
		const { terminal } = starting;
		const lent = terminal === undefined
			? undefined
			: lend();
		const ended = await (starting.command === "node"
			? node(vscode, starting, {
					"heard": shown(terminal, lent?.its ?? {}, heard),
					"terminal": terminal && terminalOf(lent.its, terminal),
					"typing": function(type) {
						if (terminal?.[0] === true) {
							lent.its.typing?.(type);

							return;
						}

						typed.hearing(function(each) {
							type(each === null
								? null
								: textOf(each, decoder));
						});
					},
					"sending": starting.ipc === true
						? sent.hearing
						: undefined,
					"stopped": stopped
				})
			: inputOf(typed.hearing).then(async (input) => command(vscode, hub, { ...starting, "input": input }, stopped, lent?.its ?? {}))).catch((error: unknown) => unspawned(failureText(error)));

		children.delete(child);
		lent?.back();
		heard({ "ended": ended });
	}

	return {
		"said": function(childing) {
			const going = children.get(childing.child);

			if ("start" in childing) {
				void start(childing.child, childing.start);
			} else if ("type" in childing) {
				going?.typed(childing.type);
			} else if ("send" in childing) {
				going?.sent({ "channeled": childing.send });
			} else if ("disconnect" in childing) {
				going?.sent({ "unchanneled": true });
			} else {
				going?.kill();
			}
		},
		"stop": function() {
			for (const { kill } of children.values()) {
				kill();
			}
		}
	};
}
