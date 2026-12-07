// The editor's: nothing can be spawned in the editor, so each way to start a process fails as Node's does when the
// system can't, with ENOSYS. Upstream ran commands in just-bash, which the editor doesn't carry.
import type { VirtualFS } from "../virtual-fs";
import { EventEmitter } from "node:events";

function enosys(syscall: string): NodeJS.ErrnoException {
	const error: NodeJS.ErrnoException = new Error(`${syscall} ENOSYS: a process can't be started in the editor`);

	error.code = "ENOSYS";
	error.errno = -38;
	error.syscall = syscall;

	return error;
}

export function initChildProcess(_vfs: VirtualFS): void {
	// (nothing can be spawned in the browser, so there's nothing to set up)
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

export function execFileSync(_file: string, ..._args: unknown[]): never {
	throw enosys("spawnSync");
}

export function spawnSync(_command: string, ..._args: unknown[]): { "error": Error; "status": null; "pid": 0; "output": null; "stdout": null; "stderr": null; "signal": null } {
	return {
		"error": enosys("spawnSync"),
		"status": null,
		"pid": 0,
		"output": null,
		"stdout": null,
		"stderr": null,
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
	"initChildProcess": initChildProcess
};
