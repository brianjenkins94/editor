// The editor's: a page can start no process, so what a program starts is started by its host: the editor's run worker has
// the workbench run node as a run of its own, and another command as its terminal does, in just-bash (D-46). Where there's
// no host, each way to start one fails as Node's does when the system can't, with ENOSYS.
import { EventEmitter } from "node:events";
import { Readable, Writable } from "node:stream";
import { isEntry } from "@brianjenkins94/util/env";
import { keep, letGo } from "./alive";
import { carried } from "./async_hooks";

// What a child came to, as its host says: its exit and what it printed, or why it couldn't be started, with Node's
// code for that (ENOENT: there's no such command).
// stdout is bytes, a character each, where the host says so.
export interface Spawned { "status": number | null; "stdout": string; "stderr": string; "error"?: string; "code"?: string; "stdoutKind"?: "bytes" }

type Stdio = "ignore" | "inherit" | "ipc" | "pipe";

export interface SpawnOptions { "cwd"?: string | URL; "env"?: Record<string, string | undefined>; "encoding"?: BufferEncoding | "buffer" | null; "stdio"?: unknown; "input"?: Uint8Array | string; "shell"?: boolean | string; "timeout"?: number; "signal"?: AbortSignal; "killSignal"?: string }

// A command as its host takes it: its input bytes, a character each, whether it's given a channel, as fork gives one,
// and which of its stdin, stdout and stderr are the terminal its parent is in: what it prints there its host shows, as it's
// printed.
export interface ChildStart { "terminal"?: [boolean, boolean, boolean]; "command": string; "args": string[]; "cwd"?: string; "env"?: Record<string, string | undefined>; "input"?: string; "ipc"?: boolean }

// What runs a command to its end while the program waits.
export type Spawner = (starting: ChildStart) => Spawned;

// What a child says as it runs beside the program: what it prints, what it sends on its channel, and what it came to.
export type ChildSaid = { "stream": "err" | "out"; "data": string; "bytes"?: boolean } | { "message": unknown } | { "disconnected": true } | { "ended": Spawned };

// A child its host started, to be typed to (null ends its input), sent to and stopped.
export interface Child { "type": (typed: string | null) => void; "send": (message: unknown) => void; "disconnect": () => void; "kill": () => void }

export type Starter = (starting: ChildStart, heard: (said: ChildSaid) => void) => Child;

// The process that spawns, whose stdout and stderr a child's are where it inherits them: the program's, which isn't the
// global one in the editor's run worker.
type Parent = () => { "stdin"?: { "isTTY"?: boolean }; "stdout": { "isTTY"?: boolean; "write": (text: Uint8Array | string) => unknown }; "stderr": { "isTTY"?: boolean; "write": (text: Uint8Array | string) => unknown } };

export interface Host { "spawner": Spawner; "starter": Starter; "parent": Parent }

let host: Host | undefined;

export function setChildHost(given: Host | undefined): void {
	host = given;
}

// Whatever `run` starts comes to `spawned` and isn't run: a gate's answer to a command it doesn't let through.
export function answeringAs<T>(spawned: Spawned, run: () => T): T {
	const outer = host;

	host = {
		"parent": outer?.parent ?? (() => process),
		"spawner": () => spawned,
		"starter": function(_starting, heard) {
			setTimeout(function() {
				heard({ "ended": spawned });
			}, 0);

			return { "type": () => undefined, "send": () => undefined, "disconnect": () => undefined, "kill": () => undefined };
		}
	};

	try {
		return run();
	} finally {
		host = outer;
	}
}

// A spawn's arguments, as Node takes them: its arguments and options each optional, and either null.
function given(rest: unknown[]): { "args": string[]; "options": SpawnOptions } {
	const [first, second] = rest;

	return Array.isArray(first)
		? { "args": first.map(String), "options": second ?? {} }
		: { "args": [], "options": (first ?? second ?? {}) as SpawnOptions };
}

// (each character a byte, so what isn't text goes through as it is)
const bytesOf = (data: Uint8Array | string): string => Buffer.from(data as string).toString("latin1");

// A shell's line is sh's to run, as Node runs one.
function starting(command: string, args: string[], { cwd, env, input, shell }: SpawnOptions): ChildStart {
	const [name, given] = shell === undefined || shell === false
		? [command, args]
		: ["sh", ["-c", [command, ...args].join(" ")]];

	return {
		"command": name,
		"args": given,
		"cwd": cwd instanceof URL
			? decodeURIComponent(cwd.pathname)
			: cwd,
		"env": env,
		"input": input === undefined
			? undefined
			: bytesOf(input)
	};
}

// Which of them are its parent's terminal, if any is.
function terminalOf(stdio: Stdio[], { stdin, stdout, stderr }: ReturnType<Parent>): ChildStart["terminal"] {
	const [reads, writes, errs] = [stdin, stdout, stderr].map((stream, at) => stdio[at] === "inherit" && stream?.isTTY === true);

	return reads || writes || errs
		? [reads, writes, errs]
		: undefined;
}

function enosys(syscall: string): NodeJS.ErrnoException {
	return Object.assign(new Error(`${syscall} ENOSYS: a process can't be started in the editor`), {
		"code": "ENOSYS",
		"errno": -38,
		"syscall": syscall
	});
}

// Why it couldn't be started, as Node says it.
function unstarted(syscall: string, command: string, args: string[], { error, code }: Spawned): Error {
	return Object.assign(new Error(code === undefined
		? error
		: `${syscall} ${command} ${code}`), code === undefined
		? {}
		: { "code": code, "syscall": `${syscall} ${command}`, "path": command, "spawnargs": args });
}

function stdioOf(stdio: unknown, otherwise: Stdio[] = ["pipe", "pipe", "pipe"]): Stdio[] {
	if (stdio === undefined || stdio === null) {
		return otherwise;
	}

	return typeof stdio === "string"
		? Array.from({ "length": 3 }, () => stdio as Stdio)
		: (stdio as (Stdio | number | object | null | undefined)[]).map(function(each, at) {
				if (each === null || each === undefined) {
					return otherwise[at] ?? "pipe";
				}

				// (process.stdout, or its number, is the program's own)
				return typeof each === "string"
					? each
					: "inherit";
			});
}

// What it printed, as the options ask for it: a string with an encoding, else a Buffer.
function printed(data: Buffer, { encoding }: SpawnOptions): Buffer | string {
	return encoding === undefined || encoding === null || encoding === "buffer"
		? data
		: data.toString(encoding);
}

interface Ran { "status": number | null; "stdout": Buffer | string | null; "stderr": Buffer | string | null }

// The command run to its end while the program waits, what it printed given back or written to the program's own.
function ranSync(command: string, args: string[], options: SpawnOptions, otherwise?: Stdio[]): Ran {
	if (host === undefined) {
		throw enosys("spawnSync");
	}

	const stdio = stdioOf(options.stdio, otherwise);
	const terminal = terminalOf(stdio, host.parent());
	const spawned = host.spawner({ ...starting(command, args, options), "terminal": terminal });

	if (spawned.error !== undefined) {
		throw Object.assign(unstarted("spawnSync", command, args, spawned), { "status": null, "signal": null });
	}

	const { stdout, stderr } = host.parent();
	const kept = (at: number, data: Buffer, own: typeof stdout) => {
		if (stdio[at] === "inherit" && terminal?.[at] !== true) {
			own.write(data);
		}

		return stdio[at] === "pipe"
			? printed(data, options)
			: null;
	};

	return {
		"status": spawned.status,
		"stdout": kept(1, Buffer.from(spawned.stdout, spawned.stdoutKind === "bytes"
			? "latin1"
			: "utf8"), stdout),
		"stderr": kept(2, Buffer.from(spawned.stderr), stderr)
	};
}

// What the child came to, and what it printed.
export function spawnSync(command: string, ...rest: unknown[]) {
	const { args, options } = given(rest);

	try {
		const { status, stdout, stderr } = ranSync(command, args, options);

		return {
			"status": status,
			"pid": 0,
			"output": [null, stdout, stderr],
			"stdout": stdout,
			"stderr": stderr,
			"signal": null
		};
	} catch (error) {
		return {
			"error": error as Error,
			"status": null,
			"pid": 0,
			"output": null,
			"stdout": null,
			"stderr": null,
			"signal": null
		};
	}
}

// What the child printed to stdout; what it printed to stderr goes to this process's, as Node's does unless stdio says
// otherwise. One that exits other than 0 throws, with its exit and what it printed.
function output(line: string, command: string, args: string[], options: SpawnOptions): Buffer | string | null {
	const { status, stdout, stderr } = ranSync(command, args, options);

	if (options.stdio === undefined && stderr.length > 0) {
		host.parent().stderr.write(stderr);
	}

	if (status !== 0) {
		throw Object.assign(new Error(["Command failed: " + line, ...stderr === null || stderr.length === 0
			? []
			: [String(stderr)]].join("\n")), {
			"status": status,
			"signal": null,
			"output": [null, stdout, stderr],
			"pid": 0,
			"stdout": stdout,
			"stderr": stderr
		});
	}

	return stdout;
}

export function execFileSync(file: string, ...rest: unknown[]): Buffer | string | null {
	const { args, options } = given(rest);

	return output([file, ...args].join(" "), file, args, options);
}

export function execSync(line: string, options: SpawnOptions = {}): Buffer | string | null {
	return output(line, line, [], { ...options, "shell": true });
}

let started = 1000;

// A child runs beside the program: it's heard as it prints, can be written to and stopped, and keeps the program going
// until it ends, unless it's unref'd. (its host asks for a command's whole input before it runs it, and node's as it's written)
export class ChildProcess extends EventEmitter {
	public stdin: Writable | null = null;
	public stdout: Readable | null = null;
	public stderr: Readable | null = null;
	public stdio: (Readable | Writable | null)[] = [];
	public exitCode: number | null = null;
	public signalCode: string | null = null;
	public killed = false;
	public connected = false;
	public pid: number | undefined;
	public spawnfile = "";
	public spawnargs: string[] = [];

	private child: Child | undefined;
	private unrefed = false;

	public send(message: unknown, ...rest: unknown[]): boolean {
		const sent = rest.find((each) => typeof each === "function") as ((error: Error | null) => void) | undefined;

		if (!this.connected) {
			const error = Object.assign(new Error("Channel closed"), { "code": "ERR_IPC_CHANNEL_CLOSED" });

			setTimeout(() => {
				if (sent === undefined) {
					this.emit("error", error);
				} else {
					sent(error);
				}
			}, 0);

			return false;
		}

		this.child.send(message);

		if (sent !== undefined) {
			setTimeout(sent, 0, null);
		}

		return true;
	}

	public disconnect(): void {
		if (this.connected) {
			this.child.disconnect();
			this.left();
		}
	}

	public kill(signal: number | string = "SIGTERM"): boolean {
		if (this.child === undefined || this.exitCode !== null || this.signalCode !== null) {
			return false;
		}

		// (0 only asks whether it's there)
		if (signal !== 0) {
			this.killed = true;
			this.signalCode = typeof signal === "string"
				? signal
				: "SIGTERM";
			this.child.kill();
		}

		return true;
	}

	public ref(): void {
		this.unrefed = false;

		if (this.child !== undefined) {
			keep(this);
		}
	}

	public unref(): void {
		this.unrefed = true;
		letGo(this);
	}

	// eslint-disable-next-line ts/naming-convention -- The underscore marks it internal.
	public _start(command: string, args: string[], options: SpawnOptions, ipc: boolean): this {
		const { starter, parent } = host ?? {};
		const stdio = stdioOf(options.stdio);
		const begins = { ...starting(command, args, options), "ipc": ipc || stdio.includes("ipc"), "terminal": parent === undefined ? undefined : terminalOf(stdio, parent()) };
		const own = [undefined, "stdout", "stderr"] as const;
		const read = (at: 1 | 2) => (stdio[at] === "pipe"
			? new Readable({ "read": () => undefined })
			: null);

		this.spawnfile = begins.command;
		this.spawnargs = [begins.command, ...begins.args];
		this.stdout = read(1);
		this.stderr = read(2);
		this.stdin = stdio[0] === "pipe"
			? new Writable({
					"write": (chunk: Buffer, _encoding, written) => {
						this.child?.type(bytesOf(chunk));
						written();
					},
					"final": (ended) => {
						this.child?.type(null);
						ended();
					}
				})
			: null;
		this.stdio = [this.stdin, this.stdout, this.stderr];

		if (starter === undefined) {
			setTimeout(() => {
				this.emit("error", enosys("spawn"));
			}, 0);

			return this;
		}

		this.connected = begins.ipc;
		this.child = starter(begins, carried((said: ChildSaid) => {
			if ("ended" in said) {
				this.over(said.ended, command, args);
			} else if ("message" in said) {
				if (this.connected) {
					this.emit("message", said.message);
				}
			} else if ("disconnected" in said) {
				this.left();
			} else {
				const at = said.stream === "out"
					? 1
					: 2;
				const data = Buffer.from(said.data, said.bytes === true
					? "latin1"
					: "utf8");

				if (stdio[at] === "inherit") {
					parent()[own[at]].write(data);
				} else {
					this.stdio[at] !== null && (this.stdio[at] as Readable).push(data);
				}
			}
		}));
		started += 1;
		this.pid = started;

		if (!this.unrefed) {
			keep(this);
		}

		if (stdio[0] !== "pipe" && begins.terminal?.[0] !== true) {
			this.child.type(null);
		}

		this.stops(options);
		setTimeout(() => {
			if (this.child !== undefined) {
				this.emit("spawn");
			}
		}, 0);

		return this;
	}

	private stops({ timeout = 0, signal, killSignal }: SpawnOptions): void {
		if (timeout > 0) {
			const timer = setTimeout(() => {
				this.kill(killSignal);
			}, timeout);

			this.once("exit", function() {
				clearTimeout(timer);
			});
		}

		if (signal !== undefined) {
			const abort = () => {
				if (this.kill(killSignal)) {
					this.emit("error", Object.assign(new Error("The operation was aborted", { "cause": signal.reason }), {
						"name": "AbortError",
						"code": "ABORT_ERR"
					}));
				}
			};

			if (signal.aborted) {
				setTimeout(abort, 0);
			} else {
				signal.addEventListener("abort", abort, { "once": true });
				this.once("exit", function() {
					signal.removeEventListener("abort", abort);
				});
			}
		}
	}

	private left(): void {
		if (this.connected) {
			this.connected = false;
			this.emit("disconnect");
		}
	}

	private over(spawned: Spawned, command: string, args: string[]): void {
		this.child = undefined;
		letGo(this);

		if (spawned.error !== undefined) {
			this.pid = undefined;
			this.emit("error", unstarted("spawn", command, args, spawned));

			return;
		}

		this.stdout?.push(Buffer.from(spawned.stdout, spawned.stdoutKind === "bytes"
			? "latin1"
			: "utf8"));
		this.stderr?.push(Buffer.from(spawned.stderr));

		if (this.signalCode === null) {
			this.exitCode = spawned.status;
		}

		this.left();
		this.emit("exit", this.exitCode, this.signalCode);

		// (it's closed once what it printed has been read, as Node's is)
		let open = 1;
		const closed = () => {
			open -= 1;

			if (open === 0) {
				this.emit("close", this.exitCode, this.signalCode);
			}
		};

		for (const stream of [this.stdout, this.stderr]) {
			if (stream !== null) {
				stream.push(null);

				if (!stream.closed) {
					open += 1;
					stream.once("close", closed);

					if (stream.listenerCount("data") + stream.listenerCount("readable") === 0) {
						stream.resume();
					}
				}
			}
		}

		setTimeout(closed, 0);
	}
}

export function spawn(command: string, ...rest: unknown[]): ChildProcess {
	const { args, options } = given(rest);

	return new ChildProcess()._start(command, args, options, false);
}

// Node with a channel to the program, its output the program's own unless it's silent.
export function fork(file: string | URL, ...rest: unknown[]): ChildProcess {
	const { args, options } = given(rest) as { "args": string[]; "options": SpawnOptions & { "silent"?: boolean; "execArgv"?: string[] } };

	return new ChildProcess()._start("node", [
		...options.execArgv ?? [],
		file instanceof URL
			? decodeURIComponent(file.pathname)
			: file,
		...args
	], {
		...options,
		"stdio": options.stdio ?? (options.silent === true
			? "pipe"
			: "inherit")
	}, true);
}

type Done = (error: Error | null, stdout: Buffer | string, stderr: Buffer | string) => void;

// The child, and what it printed once it ends, as a string unless a Buffer is asked for: an error where it couldn't be
// started, was stopped or exited other than 0.
function gathering(line: string, child: ChildProcess, options: SpawnOptions, done: Done | undefined): ChildProcess {
	const { encoding = "utf8" } = options;
	const chunks: Record<"stderr" | "stdout", Buffer[]> = { "stdout": [], "stderr": [] };
	const all = (stream: "stderr" | "stdout") => printed(Buffer.concat(chunks[stream]), { "encoding": encoding });
	let failed: Error | undefined;

	for (const stream of ["stdout", "stderr"] as const) {
		child[stream]?.on("data", function(chunk: Buffer) {
			chunks[stream].push(chunk);
		});
	}

	child.on("error", function(error) {
		failed = error;

		if (child.pid === undefined) {
			done?.(Object.assign(error, { "cmd": line }), all("stdout"), all("stderr"));
		}
	});
	child.on("close", function(code: number | null, signal: string | null) {
		if (done === undefined) {
			return;
		}

		if (code === 0 && signal === null && failed === undefined) {
			done(null, all("stdout"), all("stderr"));

			return;
		}

		done(failed ?? Object.assign(new Error(`Command failed: ${line}\n${String(all("stderr"))}`), {
			"code": code,
			"killed": child.killed,
			"signal": signal,
			"cmd": line,
			"stdout": all("stdout"),
			"stderr": all("stderr")
		}), all("stdout"), all("stderr"));
	});

	return child;
}

const doneOf = (rest: unknown[]): Done | undefined => rest.find((each) => typeof each === "function") as Done | undefined;

export function exec(line: string, ...rest: unknown[]): ChildProcess {
	const { options } = given(rest.filter((each) => typeof each !== "function"));

	return gathering(line, new ChildProcess()._start(line, [], { ...options, "shell": true, "stdio": "pipe" }, false), options, doneOf(rest));
}

export function execFile(file: string, ...rest: unknown[]): ChildProcess {
	const { args, options } = given(rest.filter((each) => typeof each !== "function"));

	return gathering([file, ...args].join(" "), new ChildProcess()._start(file, args, { ...options, "stdio": "pipe" }, false), options, doneOf(rest));
}

// (promisified, each gives what its child printed on both, as Node's do, with the child on the promise)
for (const each of [exec, execFile]) {
	Object.defineProperty(each, Symbol.for("nodejs.util.promisify.custom"), {
		"value": function(command: string, ...rest: unknown[]) {
			const { promise, resolve, reject } = Promise.withResolvers<{ "stdout": Buffer | string; "stderr": Buffer | string }>();
			const child = each(command, ...rest, function(error: Error | null, stdout: Buffer | string, stderr: Buffer | string) {
				if (error === null) {
					resolve({ "stdout": stdout, "stderr": stderr });
				} else {
					reject(Object.assign(error, { "stdout": stdout, "stderr": stderr }));
				}
			});

			return Object.assign(promise, { "child": child });
		}
	});
}

export default {
	"exec": exec,
	"execSync": execSync,
	"execFile": execFile,
	"execFileSync": execFileSync,
	"spawn": spawn,
	"spawnSync": spawnSync,
	"fork": fork,
	"ChildProcess": ChildProcess
};

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const real = await import("node:child_process");
	const { promisify } = await import("node:util");
	const path = await import("node:path");
	const os = await import("node:os");
	const fs = await import("node:fs/promises");
	const folder = await fs.mkdtemp(path.join(os.tmpdir(), "children-"));
	const nodeOr = (command: string) => (command === "node"
		? process.execPath
		: command);

	// Over a host that starts real processes, as the workbench starts runs, each way to start one comes to what Node's
	// does: what it prints and when, its input, its exit, its channel and why it couldn't be started.
	setChildHost({
		"parent": () => process,
		"spawner": function({ command, args, cwd, env, input = "" }) {
			const { status, stdout, stderr, error } = command === "sh"
				? real.spawnSync(args[1], { "cwd": cwd, "env": env, "input": Buffer.from(input, "latin1"), "shell": true })
				: real.spawnSync(nodeOr(command), args, { "cwd": cwd, "env": env, "input": Buffer.from(input, "latin1") });

			return error === undefined
				? { "status": status, "stdout": stdout.toString("latin1"), "stderr": String(stderr), "stdoutKind": "bytes" }
				: { "status": null, "stdout": "", "stderr": "", "error": error.message, "code": (error as NodeJS.ErrnoException).code };
		},
		"starter": function({ command, args, cwd, env, ipc }, heard) {
			const child = command === "sh"
				? real.spawn(args[1], { "cwd": cwd, "env": env, "shell": true })
				: real.spawn(nodeOr(command), args, { "cwd": cwd, "env": env, "stdio": ipc === true ? ["pipe", "pipe", "pipe", "ipc"] : "pipe" });

			for (const [stream, from] of [["out", child.stdout], ["err", child.stderr]] as const) {
				from.on("data", function(chunk: Buffer) {
					heard({ "stream": stream, "data": chunk.toString("latin1"), "bytes": true });
				});
			}

			child.on("message", (message) => {
				heard({ "message": message });
			});
			child.on("disconnect", () => {
				heard({ "disconnected": true });
			});
			child.on("error", ({ message, code }: NodeJS.ErrnoException) => {
				heard({ "ended": { "status": null, "stdout": "", "stderr": "", "error": message, "code": code } });
			});
			child.on(ipc === true ? "exit" : "close", (status) => {
				if (child.pid !== undefined) {
					heard({ "ended": { "status": status, "stdout": "", "stderr": "" } });
				}
			});

			return {
				"type": function(typed) {
					if (typed === null) {
						child.stdin.end();
					} else {
						child.stdin.write(typed, "latin1");
					}
				},
				"send": (message) => {
					child.send(message as object);
				},
				"disconnect": () => {
					child.disconnect();
				},
				"kill": () => {
					child.kill();
				}
			};
		}
	});

	async function said(children: typeof real): Promise<unknown[]> {
		const seen: unknown[] = [];
		const node = "node";
		const failure = (error: unknown) => {
			const { code, status, signal, stdout, stderr, killed, cmd, syscall } = error as Record<string, unknown>;

			seen.push([code, status, signal, stdout === undefined ? undefined : String(stdout as string), stderr === undefined ? undefined : String(stderr as string), killed, cmd, syscall]);
		};

		seen.push(String(children.execSync("node -p 1+1")), children.execFileSync(node, ["-p", "2"], { "encoding": "utf8" }));

		for (const fails of [
			() => children.execSync("node -e process.exit(3)", { "stdio": "pipe" }),
			() => children.execFileSync(node, ["-e", "console.error('why'); process.exit(4)"], { "stdio": "pipe" }),
			() => children.execFileSync("no-such-command", [])
		]) {
			try {
				fails();
			} catch (error) {
				failure(error);
			}
		}

		const ran = children.spawnSync(node, ["-e", "process.stdin.pipe(process.stdout)"], { "input": "héllo", "encoding": "utf8" });

		seen.push([ran.status, ran.signal, ran.stdout, ran.stderr], children.spawnSync(node, ["-e", ""], { "stdio": "ignore" }).stdout);
		seen.push(await promisify(children.execFile)(node, ["-p", "3"]), await promisify(children.exec)("node -p 4"));
		await promisify(children.exec)("node -e process.exit(5)").catch(failure);
		await promisify(children.execFile)("no-such-command").catch(failure);

		// (one still running answers what it's written, and is stopped)
		const beside = children.spawn(node, ["-e", "process.stdin.on('data', (data) => process.stdout.write('got ' + data))"]);
		const heard = async () => new Promise((resolve) => {
			beside.stdout.once("data", (data) => {
				resolve(String(data));
			});
		});

		beside.stdin.write("one");
		seen.push(await heard());
		beside.stdin.write("two");
		seen.push(await heard(), beside.exitCode, beside.killed, beside.kill(), beside.killed);
		seen.push(await new Promise((resolve) => {
			beside.on("exit", (...given) => {
				resolve(given);
			});
		}));

		// (a fork talks on its channel until it's left)
		const forked = children.fork(path.join(folder, "child.cjs"), ["given"], { "silent": true });

		forked.send({ "n": 1 });
		seen.push(await new Promise((resolve) => {
			forked.on("message", (message) => {
				forked.disconnect();
				resolve(message);
			});
		}), await new Promise((resolve) => {
			forked.on("exit", (...given) => {
				resolve(given);
			});
		}), forked.connected);

		return seen;
	}

	try {
		await fs.writeFile(path.join(folder, "child.cjs"), "process.on('message', (message) => process.send({ n: message.n + 1, given: process.argv[2] }));");
		assert.deepEqual(await said({ exec, execFile, execFileSync, execSync, fork, spawn, spawnSync } as never), await said(real));

		// What a gate answers in place of a command comes to the same, however it's started.
		const refused = { "status": null, "stdout": "", "stderr": "", "error": "EACCES", "code": "EACCES" };

		assert.throws(() => answeringAs(refused, () => execFileSync("git", ["push"])), { "code": "EACCES" });
		await assert.rejects(answeringAs(refused, () => (promisify(execFile) as (file: string, args: string[]) => Promise<unknown>)("git", ["push"])), { "code": "EACCES" });
		assert.deepEqual(await answeringAs({ "status": 0, "stdout": "main\n", "stderr": "" }, async () => (promisify(exec) as (line: string) => Promise<unknown>)("git branch")), { "stdout": "main\n", "stderr": "" });
	} finally {
		setChildHost(undefined);
		await fs.rm(folder, { "recursive": true, "force": true });
	}
}
