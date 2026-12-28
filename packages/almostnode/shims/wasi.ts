import type { WASIOptions } from "@tybys/wasm-util";
// eslint-disable-next-line ts/no-restricted-imports -- a WebAssembly program's files: it needs all of Node's API and raw bytes, which util/fs leaves out
import * as disk from "node:fs";
import { isEntry } from "@brianjenkins94/util/env";
import { WASI as Preview1 } from "@tybys/wasm-util";
import { installing } from "./installs";

// A directory opened is a descriptor of its own, as Node's is and ZenFS's isn't: WASI preopens one, and opens one to read
// it. (numbered past any file's)
const directories = new Map<number, string>();
let nextDirectory = 2 ** 20;

// WORKAROUND: ZenFS looks a path up through a file as if the file were a directory, and fails with EIO, or a SyntaxError
// where the file is JSON, where Node fails with ENOTDIR, which WASI answers as "not found". rolldown looks for a
// tsconfig.json under its entry so.
// SOURCE: https://github.com/zen-fs/core/issues/331
// TODO: @zenfs/core 3.0.0 fixes it, and this goes once that's installed: the week's cooldown lets it in on 2026-12-17.
// 3.0 is a major: umount is async (npm/stores.ts, shell/git-clone.ts take umountSync), and ino is a bigint.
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

// (what the module looks for under a node_modules is installed as it first looks, as a program's is)
function looked<T extends (path: disk.PathLike, ...rest: never[]) => unknown>(syscall: string, call: T): T {
	const retried = installing(call);

	return function(path: disk.PathLike, ...rest: never[]) {
		try {
			return retried(path, ...rest);
		} catch (error) {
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

export const wasiFiles = {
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

// (what @tybys/wasm-util has no answer for it throws through the compiled code, which ends the thread it's on: WASI's
// errno for each the disk fails with)
const ERRNO: Record<string, number> = {
	"EAGAIN": 6,
	"EBUSY": 10,
	"EDEADLK": 16,
	"EIO": 29,
	"ENOSPC": 51
};

function answered<T extends (...args: never[]) => unknown>(call: T): T {
	return function(...args: never[]) {
		try {
			return call(...args);
		} catch (error) {
			const errno = ERRNO[(error as NodeJS.ErrnoException).code];

			if (errno === undefined) {
				throw error;
			}

			return errno;
		}
	} as T;
}

// The memory a napi-rs package's threads share, which its loader asks for in full as it starts: 1 GB in rolldown's and
// Tailwind's, 250 MB in oxc's. Each module starts in 62 MB and grows what it has as it needs to, so it's given that: what's
// asked for is set aside whether it's used or not, and a program with rolldown took 1.2 GB more than one without (F-240).
const ASKED_PAGES = new Set([4000, 16384]);
const START_PAGES = 1024;

// (WebAssembly's own class but for that, as a thread is handed one made in another, and its package checks what it is)
export const StartsSmall = new Proxy(WebAssembly.Memory, {
	"construct": function(Memory, [asked]: [WebAssembly.MemoryDescriptor]) {
		return new Memory(asked.shared === true && ASKED_PAGES.has(asked.initial) && asked.maximum === 65536
			? { ...asked, "initial": START_PAGES }
			: asked);
	}
});

// node:wasi: a WebAssembly module's system calls, as WASI preview1 has them, made on the runtime's disk, as Node's are
// made on the machine's (@tybys/wasm-util's, given node:fs). rolldown's wasm32-wasi binding opens its preopens with it.
export class WASI extends Preview1 {
	public constructor(options: WASIOptions = {}, files: object = wasiFiles) {
		super({ ...options, "fs": files as unknown as ConstructorParameters<typeof Preview1>[0]["fs"] });

		for (const [name, call] of Object.entries(this.wasiImport)) {
			this.wasiImport[name] = answered(call as (...args: never[]) => unknown);
		}
	}
}

// (node:wasi over `files`, as the host decides what's done to them)
export function wasiOver(files: object): { "WASI": typeof WASI } {
	return {
		"WASI": class extends WASI {
			public constructor(options?: WASIOptions) {
				super(options, files);
			}
		}
	};
}

export default { "WASI": WASI };

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// A disk with no space left is WASI's ENOSPC to the module, not an error through it, which ends its thread.
	assert.equal(answered(function() {
		throw Object.assign(new Error("ENOSPC"), { "code": "ENOSPC" });
	})(), 51);

	// A package's memory starts small and has room to grow to what it asked for; any other's is as it was asked for.
	const memory = new StartsSmall({ "initial": 16384, "maximum": 65536, "shared": true });

	assert.equal(memory.buffer.byteLength, START_PAGES * 65536);
	assert.equal(new WebAssembly.Memory({ "initial": 1 }) instanceof StartsSmall, true);
	memory.grow(16384 - START_PAGES);
	assert.equal(memory.buffer.byteLength, 2 ** 30);
	assert.equal(new StartsSmall({ "initial": 32, "maximum": 65536, "shared": true }).buffer.byteLength, 32 * 65536);
}
