/**
 * Node.js fs module shim
 * Node's fs over the disk's, with paths resolved against the program's cwd
 */

import type * as disk from "node:fs";
import { uint8ToBase64, uint8ToHex } from "../utils/binary-encoding";

// What a runtime reads files through: the disk, as node:fs has it.
export type Files = typeof disk;

export interface Stats {
	"isFile": () => boolean;
	"isDirectory": () => boolean;
	"isSymbolicLink": () => boolean;
	"isBlockDevice": () => boolean;
	"isCharacterDevice": () => boolean;
	"isFIFO": () => boolean;
	"isSocket": () => boolean;
	"size": number;
	"mode": number;
	"mtime": Date;
	"atime": Date;
	"ctime": Date;
	"birthtime": Date;
	"mtimeMs": number;
	"atimeMs": number;
	"ctimeMs": number;
	"birthtimeMs": number;
	"nlink": number;
	"uid": number;
	"gid": number;
	"dev": number;
	"ino": number;
	"rdev": number;
	"blksize": number;
	"blocks": number;
}

export type WatchEventType = "change" | "rename";

export type WatchListener = (eventType: WatchEventType, filename: string | null) => void;

export interface FSWatcher {
	"close": () => void;
	"ref": () => this;
	"unref": () => this;
}

interface NodeError extends Error {
	"code": string;
	"errno": number;
	"syscall": string;
	"path"?: string;
}

// An error as Node's fs throws one, with its code, errno and syscall.
function createNodeError(code: "ENOENT" | "EISDIR", syscall: string, path: string): NodeError {
	const [errno, message] = code === "ENOENT"
		? [-2, "no such file or directory"]
		: [-21, "is a directory"];

	return Object.assign(new Error(`${code}: ${message}, ${syscall} '${path}'`), {
		"code": code,
		"errno": errno,
		"syscall": syscall,
		"path": path
	});
}

const _decoder = new TextDecoder();
const _encoder = new TextEncoder();

export type PathLike = string | URL;

export interface FsShim {
	"readFileSync": ((path: PathLike) => Buffer) & ((path: PathLike, encoding: "utf8" | "utf-8") => string) & ((path: PathLike, options: { "encoding": "utf8" | "utf-8" }) => string) & ((path: PathLike, options: { "encoding"?: null }) => Buffer);
	"writeFileSync": (path: PathLike, data: string | Uint8Array) => void;
	"existsSync": (path: PathLike) => boolean;
	"mkdirSync": (path: PathLike, options?: { "recursive"?: boolean }) => void;
	"readdirSync": ((path: PathLike) => string[]) & ((path: PathLike, options: { "withFileTypes": true }) => Dirent[]) & ((path: PathLike, options?: { "withFileTypes"?: boolean; "encoding"?: string } | string) => string[] | Dirent[]);
	"statSync": (path: PathLike, options?: StatOptions) => Stats | undefined;
	"lstatSync": (path: PathLike, options?: StatOptions) => Stats | undefined;
	"fstatSync": (fd: number) => Stats;
	"unlinkSync": (path: PathLike) => void;
	"rmdirSync": (path: PathLike) => void;
	"renameSync": (oldPath: PathLike, newPath: PathLike) => void;
	"realpathSync": (path: PathLike) => string;
	"accessSync": (path: PathLike, mode?: number) => void;
	"copyFileSync": (src: PathLike, dest: PathLike) => void;
	"openSync": (path: string, flags?: string | number, mode?: number) => number;
	"closeSync": (fd: number) => void;
	"readSync": (fd: number, buffer: Buffer | Uint8Array, offset: number, length: number, position: number | null) => number;
	"writeSync": (fd: number, buffer: Buffer | Uint8Array | string, offset?: number, length?: number, position?: number | null) => number;
	"ftruncateSync": (fd: number, len?: number) => void;
	"fsyncSync": (fd: number) => void;
	"fdatasyncSync": (fd: number) => void;
	"mkdtempSync": (prefix: string) => string;
	"rmSync": (path: string, options?: { "recursive"?: boolean; "force"?: boolean }) => void;
	"watch": ((filename: string, options?: { "persistent"?: boolean; "recursive"?: boolean }, listener?: WatchListener) => FSWatcher) & ((filename: string, listener?: WatchListener) => FSWatcher);
	"readFile": ((path: string, callback: (err: Error | null, data?: Uint8Array) => void) => void) & ((path: string, options: { "encoding": string }, callback: (err: Error | null, data?: string) => void) => void);
	"stat": (path: string, callback: (err: Error | null, stats?: Stats) => void) => void;
	"lstat": (path: string, callback: (err: Error | null, stats?: Stats) => void) => void;
	"readdir": (path: string, callback: (err: Error | null, files?: string[]) => void) => void;
	"realpath": (path: string, callback: (err: Error | null, resolvedPath?: string) => void) => void;
	"access": ((path: string, callback: (err: Error | null) => void) => void) & ((path: string, mode: number, callback: (err: Error | null) => void) => void);
	"open": (path: string, flags: string | number, mode: number, callback: (err: Error | null, fd?: number) => void) => void;
	"close": (fd: number, callback: (err: Error | null) => void) => void;
	"read": (fd: number, buffer: Buffer | Uint8Array, offset: number, length: number, position: number | null, callback: (err: Error | null, count?: number) => void) => void;
	"fstat": (fd: number, callback: (err: Error | null, stats?: Stats) => void) => void;
	"createReadStream": (path: string) => unknown;
	"createWriteStream": (path: string) => unknown;
	"promises": FsPromises;
	"constants": typeof disk.constants;
}

export interface FsPromises {
	"readFile": ((path: PathLike) => Promise<Buffer>) & ((path: PathLike, encoding: "utf8" | "utf-8") => Promise<string>) & ((path: PathLike, options: { "encoding": "utf8" | "utf-8" }) => Promise<string>);
	"writeFile": (path: PathLike, data: string | Uint8Array) => Promise<void>;
	"stat": (path: PathLike) => Promise<Stats>;
	"lstat": (path: PathLike) => Promise<Stats>;
	"readdir": (path: PathLike) => Promise<string[]>;
	"mkdir": (path: PathLike, options?: { "recursive"?: boolean }) => Promise<void>;
	"unlink": (path: PathLike) => Promise<void>;
	"rmdir": (path: PathLike) => Promise<void>;
	"rename": (oldPath: PathLike, newPath: PathLike) => Promise<void>;
	"access": (path: PathLike, mode?: number) => Promise<void>;
	"realpath": (path: PathLike) => Promise<string>;
	"copyFile": (src: PathLike, dest: PathLike) => Promise<void>;
}

/**
 * Dirent class - represents a directory entry returned by readdirSync with withFileTypes: true
 */
export class Dirent {
	public name: string;
	private readonly _isDirectory: boolean;
	private readonly _isFile: boolean;

	public constructor(name: string, isDirectory: boolean, isFile: boolean) {
		this.name = name;
		this._isDirectory = isDirectory;
		this._isFile = isFile;
	}

	public isDirectory(): boolean {
		return this._isDirectory;
	}

	public isFile(): boolean {
		return this._isFile;
	}

	/* eslint-disable ts/class-methods-use-this -- Node's API has these as instance methods. */
	public isBlockDevice(): boolean {
		return false;
	}

	public isCharacterDevice(): boolean {
		return false;
	}

	public isFIFO(): boolean {
		return false;
	}

	public isSocket(): boolean {
		return false;
	}

	public isSymbolicLink(): boolean {
		return false;
	}
	/* eslint-enable ts/class-methods-use-this */
}

/**
 * Create a Buffer-like object from Uint8Array
 * This is a minimal Buffer implementation for browser compatibility
 */
function createBuffer(data: Uint8Array): Buffer {
	const buffer = data as Buffer;

  // Add Buffer-specific methods
	Object.defineProperty(buffer, "toString", {
		"value": function(encoding?: string) {
			if (encoding === "utf8" || encoding === "utf-8" || !encoding) {
				return _decoder.decode(this);
			}

			if (encoding === "base64") {
				return uint8ToBase64(this);
			}

			if (encoding === "hex") {
				return uint8ToHex(this);
			}

			throw new Error(`Unsupported encoding: ${encoding}`);
		},
		"writable": true,
		"configurable": true
	});

	return buffer;
}

/**
 * Convert a path-like value to a string path
 * Handles URL objects (file:// protocol) and Buffer
 */

function toPath(pathLike: unknown, getCwd?: () => string): string {
	let path: string;

	if (typeof pathLike === "string") {
		path = pathLike;
	} else if (pathLike instanceof URL) {
    // Handle file:// URLs
		if (pathLike.protocol === "file:") {
			// (what reads as its host is its path's first folder: Chrome gives `file:${__filename}`, as esbuild's output writes
			// it, as file://node_modules/…)
			path = decodeURIComponent(pathLike.host === ""
				? pathLike.pathname
				: `/${pathLike.host}${pathLike.pathname}`);
		} else {
			throw new Error(`Unsupported URL protocol: ${pathLike.protocol}`);
		}
	} else if (Buffer.isBuffer(pathLike)) {
		path = pathLike.toString("utf8");
	} else if (pathLike && typeof pathLike === "object" && "toString" in pathLike) {
		// eslint-disable-next-line ts/no-base-to-string -- Any object is taken by its string, as Node's shim always has.
		path = String(pathLike);
	} else {
		throw new TypeError(`Path must be a string, URL, or Buffer. Received: ${typeof pathLike}`);
	}

  // Resolve relative paths against cwd
	if (!path.startsWith("/") && getCwd) {
		const cwd = getCwd();

		path = cwd.endsWith("/")
			? cwd + path
			: cwd + "/" + path;
	}

	return path;
}

// File descriptor tracking
interface FileDescriptor {
	"path": string;
	"position": number;
	"flags": string;
	"content": Uint8Array;
}

const fdMap = new Map<number, FileDescriptor>();
let nextFd = 3; // Start at 3 (0, 1, 2 are stdin, stdout, stderr)

// Call tracking for infinite loop detection
const callTracker = {
	"statSync": new Map<string, number>(),
	"readdirSync": new Map<string, number>(),
	"lastReset": Date.now()
};

function trackCall(method: "statSync" | "readdirSync", path: string): void {
  // Reset counters every 500ms to allow legitimate repeated calls
	const now = Date.now();

	if (now - callTracker.lastReset > 500) {
		callTracker.statSync.clear();
		callTracker.readdirSync.clear();
		callTracker.lastReset = now;
	}

	const map = callTracker[method];
	const count = (map.get(path) || 0) + 1;

	map.set(path, count);

  // Log at different thresholds to understand the pattern
	if (count === 10 && path.includes("_generated")) {
		console.warn(`[fs] ${method} called ${count}x on ${path}`);
    // Print full stack trace at 10 calls to see the call path
		const err = new Error("Stack of the repeated calls.");

		console.log(`[fs] Stack at ${count} calls:`, err.stack?.split("\n").slice(1, 10).join("\n"));
	}

	if (count === 50) {
		console.warn(`[fs] Potential infinite loop: ${method} called ${count}+ times on ${path}`);
	}
}

export interface StatOptions { "throwIfNoEntry"?: boolean }

// A stat that may find nothing, as Node's does given throwIfNoEntry: false, as TypeScript asks whether a file exists. Its
// miss's exception is made without a stack, as nothing sees it, and the editor's disk (ZenFS) captures two for each:
// typescript-eslint asks about 6,000 times as it lints a file.
function statOf(stat: (path: string) => Stats, path: string, options: StatOptions | undefined): Stats | undefined {
	if (options?.throwIfNoEntry !== false) {
		return stat(path);
	}

	const { stackTraceLimit } = Error;

	Error.stackTraceLimit = 0;

	try {
		return stat(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") {
			return undefined;
		}

		throw error;
	} finally {
		Error.stackTraceLimit = stackTraceLimit;
	}
}

function settle<T>(work: () => T): Promise<T> {
	return new Promise(function(resolve, reject) {
		try {
			resolve(work());
		} catch (error) {
			// eslint-disable-next-line ts/prefer-promise-reject-errors -- It passes on whatever the virtual filesystem threw.
			reject(error);
		}
	});
}

// What `work` gives or throws, told to a callback as Node's fs tells one: after the call has returned.
function called<T>(work: () => T, callback: (error: Error | null, result?: T) => void): void {
	void settle(work).then(function(result) {
		callback(null, result);
	}, callback);
}

// A folder's entries, and with `recursive` the entries of the folders below, by their paths from it, folder by folder
// as Node lists them.
function entriesOf(vfs: Files, path: string, recursive: boolean): string[] {
	const entries = vfs.readdirSync(path);

	if (!recursive) {
		return entries;
	}

	const folder = path.endsWith("/")
		? path
		: path + "/";

	// (what's pushed is walked too: an array's iterator reads its length at each step)
	for (const entry of entries) {
		if (vfs.statSync(folder + entry).isDirectory()) {
			entries.push(...vfs.readdirSync(folder + entry).map((name) => `${entry}/${name}`));
		}
	}

	return entries;
}

export function createFsShim(vfs: Files, getCwd?: () => string): FsShim {
  // Helper to resolve paths with cwd
	const resolvePath = (pathLike: unknown) => toPath(pathLike, getCwd);
	const { constants } = vfs;

	// An open's flags as a string, where they're numbers.
	function flagsOf(flags: string | number): string {
		if (typeof flags === "string") {
			return flags;
		}

		const mode = [constants.O_APPEND, constants.O_TRUNC].findIndex((flag) => (flags & flag) !== 0);

		if ((flags & (constants.O_WRONLY | constants.O_RDWR)) === 0) {
			return "r";
		}

		return (["a", "w"][mode] ?? "r") + "+";
	}

	const promises: FsPromises = {
		"readFile": function(pathLike: unknown, encodingOrOptions?: string | { "encoding"?: string | null }): Promise<Buffer | string> {
			return settle(function(): Buffer | string {
				const path = resolvePath(pathLike);
				let encoding: string | undefined;

				if (typeof encodingOrOptions === "string") {
					encoding = encodingOrOptions;
				} else if (encodingOrOptions?.encoding) {
					({ encoding } = encodingOrOptions);
				}

				if (encoding === "utf8" || encoding === "utf-8") {
					return vfs.readFileSync(path, "utf8");
				}

				return createBuffer(vfs.readFileSync(path));
			});
		},
		"writeFile": function(pathLike: unknown, data: string | Uint8Array): Promise<void> {
			return settle(function() {
				vfs.writeFileSync(resolvePath(pathLike), data);
			});
		},
		"stat": function(pathLike: unknown): Promise<Stats> {
			return settle(function() {
				const path = typeof pathLike === "string"
					? pathLike
					: resolvePath(pathLike);

				return vfs.statSync(path);
			});
		},
		"lstat": function(pathLike: unknown): Promise<Stats> {
			return this.stat(resolvePath(pathLike));
		},
		"readdir": function(pathLike: unknown, options?: { "withFileTypes"?: boolean } | string): Promise<string[] | Dirent[]> {
			return settle(function(): string[] | Dirent[] {
				const path = resolvePath(pathLike);
				const entries = vfs.readdirSync(path);
				const opts = typeof options === "string"
					? {}
					: options;

				if (opts?.withFileTypes) {
					return entries.map((name) => {
						const entryPath = path.endsWith("/")
							? path + name
							: path + "/" + name;
						let isDir = false;
						let isFile: boolean;

						try {
							const stat = vfs.statSync(entryPath);

							isDir = stat.isDirectory();
							isFile = stat.isFile();
						} catch {
							isFile = true;
						}

						return new Dirent(name, isDir, isFile);
					});
				}

				return entries;
			});
		},
		"mkdir": function(pathLike: unknown, options?: { "recursive"?: boolean }): Promise<void> {
			return settle(function() {
				vfs.mkdirSync(resolvePath(pathLike), options);
			});
		},
		"unlink": function(pathLike: unknown): Promise<void> {
			return settle(function() {
				vfs.unlinkSync(resolvePath(pathLike));
			});
		},
		"rmdir": function(path: string): Promise<void> {
			return settle(function() {
				vfs.rmdirSync(path);
			});
		},
		"rename": function(oldPath: string, newPath: string): Promise<void> {
			return settle(function() {
				vfs.renameSync(oldPath, newPath);
			});
		},
		"access": function(path: string, mode?: number): Promise<void> {
			return settle(function() {
				vfs.accessSync(path, mode);
			});
		},
		"realpath": function(path: string): Promise<string> {
			return settle(function() {
				return vfs.realpathSync(path);
			});
		},
		"copyFile": function(src: string, dest: string): Promise<void> {
			return settle(function() {
				vfs.copyFileSync(src, dest);
			});
		}
	} as FsPromises;

	const shim = {
		"readFileSync": function(
			pathLike: unknown,
			encodingOrOptions?: string | { "encoding"?: string | null }
		): Buffer | string {
			const path = resolvePath(pathLike);
			let encoding: string | undefined;

			if (typeof encodingOrOptions === "string") {
				encoding = encodingOrOptions;
			} else if (encodingOrOptions?.encoding) {
				({ encoding } = encodingOrOptions);
			}

			if (encoding === "utf8" || encoding === "utf-8") {
				return vfs.readFileSync(path, "utf8");
			}

			const data = vfs.readFileSync(path);

			return createBuffer(data);
		},

		"writeFileSync": function(pathLike: unknown, data: string | Uint8Array): void {
      // Handle file descriptor
			if (typeof pathLike === "number") {
				const fd = pathLike;
				const entry = fdMap.get(fd);

				if (!entry) {
					const err = new Error(`EBADF: bad file descriptor, write`) as Error & { "code": string; "errno": number };

					err.code = "EBADF";
					err.errno = -9;
					throw err;
				}

        // Convert string to Uint8Array if needed
				const bytes = typeof data === "string"
					? _encoder.encode(data)
					: data;

        // Replace entire content
				entry.content = new Uint8Array(bytes);
				entry.position = bytes.length;

				return;
			}

			const path = resolvePath(pathLike);

			vfs.writeFileSync(path, data);
		},

		"existsSync": function(pathLike: unknown): boolean {
			return vfs.existsSync(resolvePath(pathLike));
		},

		"mkdirSync": function(pathLike: unknown, options?: { "recursive"?: boolean }): void {
			const path = resolvePath(pathLike);

			vfs.mkdirSync(path, options);
		},

		"readdirSync": function(pathLike: unknown, options?: { "withFileTypes"?: boolean; "encoding"?: string; "recursive"?: boolean } | string): string[] | Dirent[] {
			const path = resolvePath(pathLike);

			trackCall("readdirSync", path);

      // Handle withFileTypes option - returns Dirent objects instead of strings
			const opts = typeof options === "string"
				? { "encoding": options }
				: options;

			const recursive = typeof options === "object" && options.recursive === true;

			if (opts?.withFileTypes && recursive) {
				throw new Error("Not yet implemented.");
			}

			const entries = entriesOf(vfs, path, recursive);

			if (opts?.withFileTypes) {
				const dirents: Dirent[] = entries.map((name) => {
					const entryPath = path.endsWith("/")
						? path + name
						: path + "/" + name;
					let isDir = false;
					let isFile: boolean;

					try {
						const stat = vfs.statSync(entryPath);

						isDir = stat.isDirectory();
						isFile = stat.isFile();
					} catch {
						isFile = true; // Default to file if stat fails
					}

					return new Dirent(name, isDir, isFile);
				});

        // Debug: Log readdirSync results for _generated
				if (path.includes("_generated")) {
					console.log(`[fs] readdirSync(${path}, withFileTypes) -> [${dirents.map((dirent) => dirent.name).join(", ")}]`);
				}

				return dirents;
			}

      // Debug: Log readdirSync results for _generated
			if (path.includes("_generated")) {
				console.log(`[fs] readdirSync(${path}) -> [${entries.join(", ")}]`);
			}

			return entries;
		},

		"statSync": function(pathLike: unknown, options?: StatOptions): Stats | undefined {
			const origPath = typeof pathLike === "string"
				? pathLike
				// eslint-disable-next-line ts/no-base-to-string -- It's only logged.
				: String(pathLike);
			const path = resolvePath(pathLike);

			trackCall("statSync", path);
			const result = statOf((at) => vfs.statSync(at), path, options);

			if (result === undefined) {
				return result;
			}

      // Debug: Log all statSync calls on _generated paths (show if path was modified)
			if (path.includes("_generated")) {
				const wasRemapped = origPath !== path;

				console.log(`[fs] statSync(${origPath}${wasRemapped
					? " -> " + path
					: ""}) -> isDir: ${result.isDirectory()}`);
			}

			return result;
		},

		"lstatSync": function(pathLike: unknown, options?: StatOptions): Stats | undefined {
			return statOf((at) => vfs.lstatSync(at), resolvePath(pathLike), options);
		},

		"fstatSync": function(fd: number): Stats {
			const entry = fdMap.get(fd);

			if (!entry) {
				const err = new Error(`EBADF: bad file descriptor, fstat`) as Error & { "code": string; "errno": number };

				err.code = "EBADF";
				err.errno = -9;
				throw err;
			}

			return vfs.statSync(entry.path);
		},

		"openSync": function(pathLike: unknown, flags: string | number = "r", _mode?: number): number {
			const path = resolvePath(pathLike);
			const flagStr = flagsOf(flags);

      // Check if file exists for read modes
			const exists = vfs.existsSync(path);
			const isWriteMode = flagStr.includes("w") || flagStr.includes("a");
			const isReadMode = flagStr.includes("r") && !flagStr.includes("+");

			if (!exists && isReadMode) {
				const err = new Error(`ENOENT: no such file or directory, open '${path}'`) as Error & { "code": string; "errno": number; "path": string };

				err.code = "ENOENT";
				err.errno = -2;
				err.path = path;
				throw err;
			}

      // Get or create content
			let content: Uint8Array;

			if (isReadMode && vfs.statSync(path).isDirectory()) {
				// (a folder opens to be read, and has nothing in it: its names are readdir's)
				content = new Uint8Array(0);
			} else if (exists && !flagStr.includes("w")) {
				content = vfs.readFileSync(path);
			} else {
				content = new Uint8Array(0);
				if (isWriteMode) {
          // Ensure parent directory exists
					const parentPath = path.substring(0, path.lastIndexOf("/")) || "/";

					if (!vfs.existsSync(parentPath)) {
						vfs.mkdirSync(parentPath, { "recursive": true });
					}
				}
			}

			const fd = nextFd;

			nextFd += 1;

			fdMap.set(fd, {
				"path": path,
				"position": flagStr.includes("a")
					? content.length
					: 0,
				"flags": flagStr,
				"content": new Uint8Array(content)
			});

			return fd;
		},

		"closeSync": function(fd: number): void {
			const entry = fdMap.get(fd);

			if (!entry) {
				return; // Silently ignore
			}

      // Write back content if it was opened for writing
			if (entry.flags.includes("w") || entry.flags.includes("a") || entry.flags.includes("+")) {
				vfs.writeFileSync(entry.path, entry.content);
			}

			fdMap.delete(fd);
		},

		"readSync": function(fd: number, buffer: Buffer | Uint8Array, offset: number, length: number, position: number | null): number {
			const entry = fdMap.get(fd);

			if (!entry) {
				const err = new Error(`EBADF: bad file descriptor, read`) as Error & { "code": string; "errno": number };

				err.code = "EBADF";
				err.errno = -9;
				throw err;
			}

			const readPos = position !== null
				? position
				: entry.position;
			const bytesToRead = Math.min(length, entry.content.length - readPos);

			if (bytesToRead <= 0) {
				return 0;
			}

			for (let index = 0; index < bytesToRead; index++) {
				buffer[offset + index] = entry.content[readPos + index];
			}

			if (position === null) {
				entry.position += bytesToRead;
			}

			return bytesToRead;
		},

		"writeSync": function(fd: number, buffer: Buffer | Uint8Array | string, offset?: number, length?: number, position?: number | null): number {
			const entry = fdMap.get(fd);

			if (!entry) {
				const err = new Error(`EBADF: bad file descriptor, write`) as Error & { "code": string; "errno": number };

				err.code = "EBADF";
				err.errno = -9;
				throw err;
			}

      // Handle string input
			let data: Uint8Array;

			if (typeof buffer === "string") {
				data = _encoder.encode(buffer);
				offset = 0;
				({ length } = data);
			} else {
				data = buffer;
				offset ??= 0;
				length ??= (data.length - offset);
			}

			const writePos = position ?? entry.position;
			const endPos = writePos + length;

      // Expand content if needed
			if (endPos > entry.content.length) {
				const newContent = new Uint8Array(endPos);

				newContent.set(entry.content);
				entry.content = newContent;
			}

      // Write data
			for (let index = 0; index < length; index++) {
				entry.content[writePos + index] = data[offset + index];
			}

			if (position === null || position === undefined) {
				entry.position = endPos;
			}

			return length;
		},

		"ftruncateSync": function(fd: number, len = 0): void {
			const entry = fdMap.get(fd);

			if (!entry) {
				const err = new Error(`EBADF: bad file descriptor, ftruncate`) as Error & { "code": string; "errno": number };

				err.code = "EBADF";
				err.errno = -9;
				throw err;
			}

			if (len < entry.content.length) {
				entry.content = entry.content.slice(0, len);
			} else if (len > entry.content.length) {
				const newContent = new Uint8Array(len);

				newContent.set(entry.content);
				entry.content = newContent;
			}
		},

		"fsyncSync": function(_fd: number): void {
      // No-op - our virtual FS doesn't have disk buffering
		},

		"fdatasyncSync": function(_fd: number): void {
      // No-op - our virtual FS doesn't have disk buffering
		},

		"mkdtempSync": function(prefix: string): string {
      // Generate a unique suffix
			const suffix = Math.random().toString(36).slice(2, 8);
			const tempDir = `${prefix}${suffix}`;
			const resolvedPath = resolvePath(tempDir);

			vfs.mkdirSync(resolvedPath, { "recursive": true });

			return resolvedPath;
		},

		"rmSync": function(pathLike: unknown, options?: { "recursive"?: boolean; "force"?: boolean }): void {
			const path = resolvePath(pathLike);

			if (!vfs.existsSync(path)) {
				if (options?.force) {
					return;
				}

				throw createNodeError("ENOENT", "rm", path);
			}

			const stats = vfs.statSync(path);

			if (stats.isDirectory()) {
				if (options?.recursive) {
          // Recursively delete directory contents
					const entries = vfs.readdirSync(path);

					for (const entry of entries) {
						const entryPath = path.endsWith("/")
							? path + entry
							: path + "/" + entry;

						this.rmSync(entryPath, options);
					}

					vfs.rmdirSync(path);
				} else {
					throw createNodeError("EISDIR", "rm", path);
				}
			} else {
				vfs.unlinkSync(path);
			}
		},

		"unlinkSync": function(pathLike: unknown): void {
			const path = resolvePath(pathLike);

      // Debug: Log unlink calls on _generated
			if (path.includes("_generated")) {
				console.log(`[fs] unlinkSync(${path})`);
			}

			vfs.unlinkSync(path);
		},

		"rmdirSync": function(pathLike: unknown): void {
			vfs.rmdirSync(resolvePath(pathLike));
		},

		"renameSync": function(oldPathLike: unknown, newPathLike: unknown): void {
			vfs.renameSync(resolvePath(oldPathLike), resolvePath(newPathLike));
		},

		"realpathSync": Object.assign(
			function realpathSync(pathLike: unknown): string {
				return vfs.realpathSync(resolvePath(pathLike));
			},
			{
				"native": function(pathLike: unknown): string {
					return vfs.realpathSync(resolvePath(pathLike));
				}
			}
		),

		"accessSync": function(pathLike: unknown, _mode?: number): void {
			vfs.accessSync(resolvePath(pathLike));
		},

		"copyFileSync": function(srcLike: unknown, destLike: unknown): void {
			const src = resolvePath(srcLike);
			const dest = resolvePath(destLike);
			const data = vfs.readFileSync(src);

			vfs.writeFileSync(dest, data);
		},

		"watch": function(
			pathLike: unknown,
			optionsOrListener?: { "persistent"?: boolean; "recursive"?: boolean } | WatchListener,
			listener?: WatchListener
		): FSWatcher {
			const path = resolvePath(pathLike);

			return typeof optionsOrListener === "function"
				? vfs.watch(path, optionsOrListener)
				: vfs.watch(path, optionsOrListener, listener);
		},

		"readFile": function(
			pathLike: unknown,
			optionsOrCallback?: { "encoding"?: string } | ((err: Error | null, data?: string | Uint8Array) => void),
			callback?: (err: Error | null, data?: string | Uint8Array) => void
		): void {
			const path = resolvePath(pathLike);

			if (typeof optionsOrCallback === "function") {
				vfs.readFile(path, optionsOrCallback);
			} else {
				vfs.readFile(path, optionsOrCallback as disk.ObjectEncodingOptions, callback);
			}
		},

		"stat": function(pathLike: unknown, callback: (err: Error | null, stats?: Stats) => void): void {
			vfs.stat(resolvePath(pathLike), callback);
		},

		"lstat": function(pathLike: unknown, callback: (err: Error | null, stats?: Stats) => void): void {
			vfs.lstat(resolvePath(pathLike), callback);
		},

		"readdir": function(
			pathLike: unknown,
			optionsOrCallback?: { "withFileTypes"?: boolean } | ((err: Error | null, files?: string[] | Dirent[]) => void),
			callback?: (err: Error | null, files?: string[] | Dirent[]) => void
		): void {
			const cb = typeof optionsOrCallback === "function"
				? optionsOrCallback
				: callback;
			const opts = typeof optionsOrCallback === "function"
				? undefined
				: optionsOrCallback;
			const path = resolvePath(pathLike);

			try {
				const entries = vfs.readdirSync(path);

				if (opts?.withFileTypes) {
					const dirents: Dirent[] = entries.map((name) => {
						const entryPath = path.endsWith("/")
							? path + name
							: path + "/" + name;
						let isDir = false;
						let isFile: boolean;

						try {
							const stat = vfs.statSync(entryPath);

							isDir = stat.isDirectory();
							isFile = stat.isFile();
						} catch {
							isFile = true;
						}

						return new Dirent(name, isDir, isFile);
					});

					cb?.(null, dirents);
				} else {
					cb?.(null, entries);
				}
			} catch (err) {
				cb?.(err as Error);
			}
		},

		"realpath": function(pathLike: unknown, callback: (err: Error | null, resolvedPath?: string) => void): void {
			vfs.realpath(resolvePath(pathLike), callback);
		},

		"access": function(
			pathLike: unknown,
			modeOrCallback?: number | ((err: Error | null) => void),
			callback?: (err: Error | null) => void
		): void {
			const path = resolvePath(pathLike);

			if (typeof modeOrCallback === "function") {
				vfs.access(path, modeOrCallback);
			} else {
				vfs.access(path, modeOrCallback, callback);
			}
		},

		"createReadStream": function(pathLike: unknown): unknown {
			return vfs.createReadStream(resolvePath(pathLike));
		},

		"createWriteStream": function(pathLike: unknown): unknown {
			return vfs.createWriteStream(resolvePath(pathLike));
		},

		"open": function(
			pathLike: unknown,
			flags: string | number | ((err: Error | null, fd?: number) => void),
			modeOrCallback?: number | ((err: Error | null, fd?: number) => void),
			callback?: (err: Error | null, fd?: number) => void
		): void {
			const [opened, how] = typeof flags === "function"
				? [flags, undefined]
				: [callback ?? modeOrCallback as NonNullable<typeof callback>, flags];

			called(() => shim.openSync(pathLike as string, how), opened);
		},

		"close": function(fd: number, callback: (err: Error | null) => void): void {
			called(() => {
				shim.closeSync(fd);
			}, callback);
		},

		"read": function(fd: number, buffer: Buffer | Uint8Array, offset: number, length: number, position: number | null, callback: (err: Error | null, count?: number) => void): void {
			called(() => shim.readSync(fd, buffer, offset, length, position), callback);
		},

		"fstat": function(fd: number, callback: (err: Error | null, stats?: Stats) => void): void {
			called(() => shim.fstatSync(fd), callback);
		},

		"promises": promises,
		"constants": constants
	} as FsShim;

	return shim;
}

export default createFsShim;
