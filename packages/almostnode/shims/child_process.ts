// The editor's: no process can be started in the editor, so each way to start one fails as Node's does when the system
// can't, with ENOSYS, but for what the spawner the runtime is given runs: the editor's run worker runs node, and the rest
// as its terminal does, in just-bash (D-46). A spawner runs a command to its end, so only the synchronous ways reach it.
import { EventEmitter } from "node:events";

// What a child came to, as the spawner says: its exit and what it printed, or why it couldn't be started, with Node's
// code for that (ENOENT: there's no such command).
export interface Spawned { "status": number | null; "stdout": string; "stderr": string; "error"?: string; "code"?: string }

export interface SpawnOptions { "cwd"?: string; "env"?: Record<string, string | undefined>; "encoding"?: BufferEncoding | "buffer"; "stdio"?: unknown }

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

// A synchronous spawn's arguments, as Node takes them: its arguments and options each optional.
function synchronous(command: string, rest: unknown[]): { "spawned": Spawned; "args": string[]; "options": SpawnOptions } {
	const args = Array.isArray(rest[0])
		? rest[0] as string[]
		: [];
	const options = (Array.isArray(rest[0])
		? rest[1]
		: rest[0]) as SpawnOptions | undefined ?? {};
	const spawned = spawner?.(command, args, options);

	if (spawned === undefined) {
		throw enosys("spawnSync");
	}

	if (spawned.error !== undefined) {
		throw Object.assign(new Error(spawned.error), spawned.code === undefined
			? {}
			: { "code": spawned.code });
	}

	return { "spawned": spawned, "args": args, "options": options };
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

export class ChildProcess extends EventEmitter {}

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

export function spawn(_command: string, ..._args: unknown[]): ChildProcess {
	const child = new ChildProcess();

	queueMicrotask(() => child.emit("error", enosys("spawn")));

	return child;
}

export function fork(_modulePath: string, ..._args: unknown[]): ChildProcess {
	return spawn(_modulePath);
}

export function execSync(_command: string, ..._args: unknown[]): never {
	throw enosys("spawnSync");
}

// What the child printed to stdout; what it printed to stderr goes to this process's, as Node's does unless stdio says
// otherwise. One that exits other than 0 throws, with its exit and what it printed.
export function execFileSync(file: string, ...rest: unknown[]): Buffer | string {
	const { spawned, args, options } = synchronous(file, rest);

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
