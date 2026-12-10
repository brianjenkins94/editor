import type { WASIOptions } from "@tybys/wasm-util";
// eslint-disable-next-line ts/no-restricted-imports -- a WebAssembly program's files: it needs all of Node's API and raw bytes, which util/fs leaves out
import * as disk from "node:fs";
import { WASI as Preview1 } from "@tybys/wasm-util";

// A directory opened is a descriptor of its own, as Node's is and ZenFS's isn't: WASI preopens one, and opens one to read
// it. (numbered past any file's)
const directories = new Map<number, string>();
let nextDirectory = 2 ** 20;

// WORKAROUND: ZenFS looks a path up through a file as if the file were a directory, and fails with EIO, or a SyntaxError
// where the file is JSON, where Node fails with ENOTDIR, which WASI answers as "not found". rolldown looks for a
// tsconfig.json under its entry so.
// SOURCE: https://github.com/zen-fs/core/issues/331
function throughFile(path: string): boolean {
	const parts = path.split("/");

	for (let end = 2; end < parts.length; end += 1) {
		try {
			if (!disk.statSync(parts.slice(0, end).join("/")).isDirectory()) {
				return true;
			}
		} catch {
			return false;
		}
	}

	return false;
}

// A package the module looks for under a node_modules, which a run's host installs when it's first needed (the
// runtime's install option), as rolldown looks for the package a tsconfig.json extends. Each is asked for once.
let install: ((name: string, fromDir: string) => boolean) | undefined;
const asked = new Set<string>();

export function setInstall(given: typeof install): void {
	install = given;
}

function installed(path: string): boolean {
	const at = path.lastIndexOf("/node_modules/");

	if (install === undefined || at === -1) {
		return false;
	}

	const parts = path.slice(at + "/node_modules/".length).split("/");
	const name = parts[0].startsWith("@")
		? parts.slice(0, 2).join("/")
		: parts[0];

	if (name === "" || asked.has(name)) {
		return false;
	}

	asked.add(name);

	return install(name, path.slice(0, at) || "/");
}

function looked<T extends (path: disk.PathLike, ...rest: never[]) => unknown>(syscall: string, call: T): T {
	return function retried(path: disk.PathLike, ...rest: never[]) {
		try {
			return call(path, ...rest);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT" && installed(String(path))) {
				return retried(path, ...rest);
			}

			if ([undefined, "EIO"].includes((error as NodeJS.ErrnoException).code) && throughFile(String(path))) {
				throw Object.assign(new Error(`ENOTDIR: not a directory, ${syscall} '${String(path)}'`), {
					"code": "ENOTDIR",
					"errno": -20,
					"syscall": syscall,
					"path": String(path)
				});
			}

			throw error;
		}
	} as T;
}

const files = {
	...disk,
	"statSync": looked("stat", disk.statSync),
	"lstatSync": looked("lstat", disk.lstatSync),
	"openSync": looked("open", function(path: disk.PathLike, flags?: disk.OpenMode, mode?: disk.Mode): number {
		try {
			return disk.openSync(path, flags, mode);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EISDIR") {
				throw error;
			}

			nextDirectory += 1;
			directories.set(nextDirectory, String(path));

			return nextDirectory;
		}
	}),
	"fstatSync": function(fd: number, options?: disk.StatOptions) {
		return directories.has(fd)
			? disk.statSync(directories.get(fd), options)
			: disk.fstatSync(fd, options);
	},
	"closeSync": function(fd: number): void {
		if (!directories.delete(fd)) {
			disk.closeSync(fd);
		}
	}
};

// node:wasi: a WebAssembly module's system calls, as WASI preview1 has them, made on the runtime's disk, as Node's are
// made on the machine's (@tybys/wasm-util's, given node:fs). rolldown's wasm32-wasi binding opens its preopens with it.
export class WASI extends Preview1 {
	public constructor(options: WASIOptions = {}) {
		super({ ...options, "fs": files as unknown as ConstructorParameters<typeof Preview1>[0]["fs"] });
	}
}

export default { "WASI": WASI };
