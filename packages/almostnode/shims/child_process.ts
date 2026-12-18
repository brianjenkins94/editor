// The editor's: no process can be started in the editor, so each way to start one fails as Node's does when the system
// can't, with ENOSYS, but for what the spawner the runtime is given runs: the editor's run worker runs node, and the rest
// as its terminal does, in just-bash (D-46). A spawner runs a command to its end, so spawn's child runs once its input is
// in, and exec and execFile don't reach it yet.
import { EventEmitter } from "node:events";
import { Readable, Writable } from "node:stream";

// What a child came to, as the spawner says: its exit and what it printed, or why it couldn't be started, with Node's
// code for that (ENOENT: there's no such command).
// stdout is bytes, a character each, where the spawner says so.
export interface Spawned { "status": number | null; "stdout": string; "stderr": string; "error"?: string; "code"?: string; "stdoutKind"?: "bytes" }

export interface SpawnOptions { "cwd"?: string; "env"?: Record<string, string | undefined>; "encoding"?: BufferEncoding | "buffer"; "stdio"?: unknown; "input"?: string }

// What runs a command to its end, or undefined for one it can't start.
export type Spawner = (command: string, args: string[], options: SpawnOptions) => Spawned | undefined;

// The process that spawns, whose stdout and stderr a child's are where it inherits them: the program's, which isn't the
// global one in the editor's run worker.
type Parent = () => { "stdout": { "write": (text: string) => unknown }; "stderr": { "write": (text: string) => unknown } };

let spawner: Spawner | undefined;
let parent: Parent = () => process;

export function setSpawner(given: Spawner | undefined, spawning: Parent = () => process): void {
	spawner = given;
	parent = spawning;
}

// A spawn's arguments, as Node takes them: its arguments and options each optional.
function given(rest: unknown[]): { "args": string[]; "options": SpawnOptions } {
	return {
		"args": Array.isArray(rest[0])
			? rest[0]
			: [],
		"options": (Array.isArray(rest[0])
			? rest[1]
			: rest[0]) ?? {}
	};
}

// What the spawner says the command came to, or why it couldn't be started.
function started(syscall: string, command: string, args: string[], options: SpawnOptions): Spawned {
	const spawned = spawner?.(command, args, options);

	if (spawned === undefined) {
		throw enosys(syscall);
	}

	if (spawned.error !== undefined) {
		throw Object.assign(new Error(spawned.error), spawned.code === undefined
			? {}
			: { "code": spawned.code });
	}

	return spawned;
}

function synchronous(command: string, rest: unknown[]): { "spawned": Spawned; "args": string[]; "options": SpawnOptions } {
	const { args, options } = given(rest);

	return {
		"spawned": started("spawnSync", command, args, options),
		"args": args,
		"options": options
	};
}

// What it printed, as the options ask for it: a string with an encoding, else a Buffer.
function printed(text: string, options: SpawnOptions): Buffer | string {
	return options.encoding === undefined || options.encoding === "buffer"
		? Buffer.from(text)
		: text;
}

function enosys(syscall: string): NodeJS.ErrnoException {
	const error: NodeJS.ErrnoException = new Error(`${syscall} ENOSYS: a process can't be started in the editor`);

	error.code = "ENOSYS";
	error.errno = -38;
	error.syscall = syscall;

	return error;
}

export class ChildProcess extends EventEmitter {
	public stdin: Writable | null = null;
	public stdout: Readable | null = null;
	public stderr: Readable | null = null;
	public exitCode: number | null = null;
}

export function exec(_command: string, ...args: unknown[]): ChildProcess {
	const callback = args.findLast((arg) => typeof arg === "function") as ((error: Error) => void) | undefined;
	const child = new ChildProcess();

	queueMicrotask(() => {
		if (callback !== undefined) {
			callback(enosys("spawn"));
		} else {
			child.emit("error", enosys("spawn"));
		}
	});

	return child;
}

export function execFile(_file: string, ...args: unknown[]): ChildProcess {
	return exec(_file, ...args);
}

// A child that runs once what's written to its stdin ends, or, with nothing written, on the turn after it's started. Then
// it prints, exits and closes, as Node's does, or, if it can't be started, says why.
export function spawn(command: string, ...rest: unknown[]): ChildProcess {
	const { args, options } = given(rest);
	const child = new ChildProcess();
	const input: Buffer[] = [];
	const stdin = new Writable({
		"write": function(chunk: Buffer, encoding, callback) {
			input.push(chunk);
			callback();
		}
	});
	let ran = false;

	child.stdin = stdin;

	// (what the child prints is pushed once it has run)
	if (options.stdio !== "inherit") {
		child.stdout = new Readable({
			"read": () => undefined
		});
		child.stderr = new Readable({
			"read": () => undefined
		});
	}

	function run() {
		if (ran) {
			return;
		}

		ran = true;

		let spawned: Spawned;

		try {
			spawned = started("spawn", command, args, {
				...options,
				"input": Buffer.concat(input).toString("latin1")
			});
		} catch (error) {
			child.emit("error", error);

			return;
		}

		if (child.stdout === null) {
			parent().stdout.write(spawned.stdout);
			parent().stderr.write(spawned.stderr);
		} else {
			child.stdout.push(Buffer.from(spawned.stdout, spawned.stdoutKind === "bytes"
				? "latin1"
				: "utf8"));
			child.stdout.push(null);
			child.stderr.push(spawned.stderr);
			child.stderr.push(null);
		}

		child.exitCode = spawned.status;
		child.emit("exit", spawned.status, null);
		setTimeout(() => child.emit("close", spawned.status, null), 0);
	}

	stdin.on("finish", run);
	setTimeout(function() {
		if (input.length === 0) {
			run();
		}
	}, 0);

	return child;
}

export function fork(_modulePath: string, ..._args: unknown[]): ChildProcess {
	return spawn(_modulePath);
}

export function execSync(_command: string, ..._args: unknown[]): never {
	throw enosys("spawnSync");
}

// What the child printed to stdout; what it printed to stderr goes to this process's, as Node's does unless stdio says
// otherwise. One that exits other than 0 throws, with its exit and what it printed. With stdio "inherit", all it printed
// is this process's, and it comes to null.
export function execFileSync(file: string, ...rest: unknown[]): Buffer | string | null {
	const { spawned, args, options } = synchronous(file, rest);

	if (options.stdio === "inherit") {
		parent().stdout.write(spawned.stdout);
		parent().stderr.write(spawned.stderr);

		if (spawned.status !== 0) {
			throw Object.assign(new Error(`Command failed: ${[file, ...args].join(" ")}`), {
				"status": spawned.status,
				"stdout": null,
				"stderr": null
			});
		}

		return null;
	}

	if (options.stdio !== undefined) {
		throw new Error("Not yet implemented.");
	}

	parent().stderr.write(spawned.stderr);

	if (spawned.status !== 0) {
		throw Object.assign(new Error(`Command failed: ${[file, ...args].join(" ")}\n${spawned.stderr}`), {
			"status": spawned.status,
			"stdout": printed(spawned.stdout, options),
			"stderr": printed(spawned.stderr, options)
		});
	}

	return printed(spawned.stdout, options);
}

// What the child came to, and what it printed, or, with stdio "inherit", printed to this process's.
export function spawnSync(command: string, ...rest: unknown[]) {
	let ran: ReturnType<typeof synchronous>;

	try {
		ran = synchronous(command, rest);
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

	const { spawned, options } = ran;

	if (options.stdio === "inherit") {
		parent().stdout.write(spawned.stdout);
		parent().stderr.write(spawned.stderr);

		return {
			"status": spawned.status,
			"pid": 0,
			"output": [null, null, null],
			"stdout": null,
			"stderr": null,
			"signal": null
		};
	}

	if (options.stdio !== undefined) {
		throw new Error("Not yet implemented.");
	}

	const stdout = printed(spawned.stdout, options);
	const stderr = printed(spawned.stderr, options);

	return {
		"status": spawned.status,
		"pid": 0,
		"output": [null, stdout, stderr],
		"stdout": stdout,
		"stderr": stderr,
		"signal": null
	};
}

export default {
	"exec": exec,
	"execSync": execSync,
	"execFile": execFile,
	"execFileSync": execFileSync,
	"spawn": spawn,
	"spawnSync": spawnSync,
	"fork": fork,
	"ChildProcess": ChildProcess,
	"setSpawner": setSpawner
};
