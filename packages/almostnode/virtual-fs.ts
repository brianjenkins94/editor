/**
 * Virtual File System - In-memory file tree with POSIX-like operations
 */

import type { VFSFileEntry, VFSSnapshot } from "./runtime-interface";
import { base64ToUint8, uint8ToBase64 } from "./utils/binary-encoding";

export interface FSNode {
	"type": "file" | "directory";
	"content"?: Uint8Array;
	"children"?: Map<string, FSNode>;
	"mtime": number;
}

// Simple EventEmitter for VFS change notifications
type VFSChangeListener = (path: string, content: string) => void;
type VFSDeleteListener = (path: string) => void;
type VFSEventListener = VFSChangeListener | VFSDeleteListener;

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

interface WatcherEntry {
	"listener": WatchListener;
	"recursive": boolean;
	"closed": boolean;
}

/**
 * Create a Node.js-style error with code property
 */
export interface NodeError extends Error {
	"code": string;
	"errno": number;
	"syscall": string;
	"path"?: string;
}

export function createNodeError(
	code: "ENOENT" | "ENOTDIR" | "EISDIR" | "EEXIST" | "ENOTEMPTY",
	syscall: string,
	path: string,
	message?: string
): NodeError {
	const errno: Record<string, number> = {
		"ENOENT": -2,
		"ENOTDIR": -20,
		"EISDIR": -21,
		"EEXIST": -17,
		"ENOTEMPTY": -39
	};

	const messages: Record<string, string> = {
		"ENOENT": "no such file or directory",
		"ENOTDIR": "not a directory",
		"EISDIR": "is a directory",
		"EEXIST": "file already exists",
		"ENOTEMPTY": "directory not empty"
	};

	const err = new Error(
		message || `${code}: ${messages[code]}, ${syscall} '${path}'`
	) as NodeError;

	err.code = code;
	err.errno = errno[code];
	err.syscall = syscall;
	err.path = path;

	return err;
}

/**
 * Normalize path - resolve . and .. segments, ensure leading /
 */
function normalizePath(path: string): string {
	if (!path.startsWith("/")) {
		path = "/" + path;
	}

	const parts = path.split("/").filter(Boolean);
	const resolved: string[] = [];

	for (const part of parts) {
		if (part === "..") {
			resolved.pop();
		} else if (part !== ".") {
			resolved.push(part);
		}
	}

	return "/" + resolved.join("/");
}

/**
 * Get path segments from normalized path
 */
function getPathSegments(path: string): string[] {
	return normalizePath(path).split("/").filter(Boolean);
}

/**
 * Get parent directory path
 */
function getParentPath(path: string): string {
	const normalized = normalizePath(path);
	const lastSlash = normalized.lastIndexOf("/");

	return lastSlash <= 0
		? "/"
		: normalized.slice(0, lastSlash);
}

/**
 * Get basename from path
 */
function getBasename(path: string): string {
	const normalized = normalizePath(path);
	const lastSlash = normalized.lastIndexOf("/");

	return normalized.slice(lastSlash + 1);
}

function callWatcher(entry: WatcherEntry, eventType: WatchEventType, filename: string): void {
	try {
		entry.listener(eventType, filename);
	} catch (err) {
		console.error("Error in file watcher:", err);
	}
}

// What a runtime reads files through: a VirtualFS, or the disk (node:fs), which has each of its methods.
export type Files = { [Method in keyof VirtualFS]: VirtualFS[Method] };

export class VirtualFS {
	private readonly root: FSNode;
	private readonly encoder = new TextEncoder();
	private readonly decoder = new TextDecoder();
	private readonly watchers = new Map<string, Set<WatcherEntry>>();
	private readonly eventListeners = new Map<string, Set<VFSEventListener>>();

	public constructor() {
		this.root = {
			"type": "directory",
			"children": new Map(),
			"mtime": Date.now()
		};
	}

  /**
   * Create a VirtualFS from a snapshot
   */
	public static fromSnapshot(snapshot: VFSSnapshot): VirtualFS {
		const vfs = new VirtualFS();

    // Sort entries to ensure directories are created before their contents
		const sortedFiles = snapshot.files
			.map((entry, index) => ({ "entry": entry, "depth": entry.path.split("/").length, "index": index }))
			.sort((one, other) => one.depth - other.depth || one.index - other.index)
			.map((x) => x.entry)
			.filter((entry) => entry.path !== "/"); // Skip root

		for (const entry of sortedFiles) {
			if (entry.type === "directory") {
				vfs.mkdirSync(entry.path, { "recursive": true });
			} else if (entry.type === "file") {
        // Decode base64 content
				let content: Uint8Array;

				if (entry.content) {
					content = base64ToUint8(entry.content);
				} else {
					content = new Uint8Array(0);
				}

        // Ensure parent directory exists
				const parentPath = entry.path.substring(0, entry.path.lastIndexOf("/")) || "/";

				if (parentPath !== "/" && !vfs.existsSync(parentPath)) {
					vfs.mkdirSync(parentPath, { "recursive": true });
				}

				vfs.writeFileSyncInternal(entry.path, content, false); // Don't emit events during restore
			}
		}

		return vfs;
	}

  /**
   * Add event listener (for change notifications to workers)
   */
	public on(event: "change", listener: VFSChangeListener): this;
	public on(event: "delete", listener: VFSDeleteListener): this;
	public on(event: string, listener: VFSEventListener): this {
		if (!this.eventListeners.has(event)) {
			this.eventListeners.set(event, new Set());
		}

		this.eventListeners.get(event).add(listener);

		return this;
	}

  /**
   * Remove event listener
   */
	public off(event: "change", listener: VFSChangeListener): this;
	public off(event: "delete", listener: VFSDeleteListener): this;
	public off(event: string, listener: VFSEventListener): this {
		const listeners = this.eventListeners.get(event);

		if (listeners) {
			listeners.delete(listener);
		}

		return this;
	}

  /**
   * Serialize the entire file tree to a snapshot (for worker transfer)
   */
	public toSnapshot(): VFSSnapshot {
		const files: VFSFileEntry[] = [];

		this.serializeNode("/", this.root, files);

		return { "files": files };
	}

  /**
   * Check if path exists
   */
	public existsSync(path: string): boolean {
		return this.getNode(path) !== undefined;
	}

  /**
   * Get stats for path
   */
	public statSync(path: string): Stats {
		const node = this.getNode(path);

		if (!node) {
			throw createNodeError("ENOENT", "stat", path);
		}

		const size = node.type === "file"
			? (node.content?.length || 0)
			: 0;
		const { mtime } = node;

		return {
			"isFile": () => node.type === "file",
			"isDirectory": () => node.type === "directory",
			"isSymbolicLink": () => false,
			"isBlockDevice": () => false,
			"isCharacterDevice": () => false,
			"isFIFO": () => false,
			"isSocket": () => false,
			"size": size,
			"mode": node.type === "directory"
				? 0o755
				: 0o644,
			"mtime": new Date(mtime),
			"atime": new Date(mtime),
			"ctime": new Date(mtime),
			"birthtime": new Date(mtime),
			"mtimeMs": mtime,
			"atimeMs": mtime,
			"ctimeMs": mtime,
			"birthtimeMs": mtime,
			"nlink": 1,
			"uid": 1000,
			"gid": 1000,
			"dev": 0,
			"ino": 0,
			"rdev": 0,
			"blksize": 4096,
			"blocks": Math.ceil(size / 512)
		};
	}

  /**
   * lstatSync - same as statSync for our virtual FS (no symlinks)
   */
	public lstatSync(path: string): Stats {
		return this.statSync(path);
	}

  /**
   * Read file contents as Uint8Array
   */
	public readFileSync(path: string): Uint8Array;
	public readFileSync(path: string, encoding: "utf8" | "utf-8"): string;
	public readFileSync(path: string, encoding?: "utf8" | "utf-8"): Uint8Array | string {
		const node = this.getNode(path);

		if (!node) {
			throw createNodeError("ENOENT", "open", path);
		}

		if (node.type !== "file") {
			throw createNodeError("EISDIR", "read", path);
		}

		const content = node.content || new Uint8Array(0);

		if (encoding === "utf8" || encoding === "utf-8") {
			return this.decoder.decode(content);
		}

		return content;
	}

  /**
   * Write data to file, creating parent directories as needed
   */
	public writeFileSync(path: string, data: string | Uint8Array): void {
		this.writeFileSyncInternal(path, data, true);
	}

  /**
   * Create directory, optionally with recursive parent creation
   */
	public mkdirSync(path: string, options?: { "recursive"?: boolean }): void {
		const normalized = normalizePath(path);

		if (options?.recursive) {
			this.ensureDirectory(normalized);

			return;
		}

		const parentPath = getParentPath(normalized);
		const basename = getBasename(normalized);

		if (!basename) {
			return; // Root directory already exists
		}

		const parent = this.getNode(parentPath);

		if (!parent) {
			throw createNodeError("ENOENT", "mkdir", parentPath);
		}

		if (parent.type !== "directory") {
			throw createNodeError("ENOTDIR", "mkdir", parentPath);
		}

		if (parent.children.has(basename)) {
			throw createNodeError("EEXIST", "mkdir", path);
		}

		parent.children.set(basename, {
			"type": "directory",
			"children": new Map(),
			"mtime": Date.now()
		});
	}

  /**
   * Read directory contents
   */
	public readdirSync(path: string): string[] {
		const node = this.getNode(path);

		if (!node) {
			throw createNodeError("ENOENT", "scandir", path);
		}

		if (node.type !== "directory") {
			throw createNodeError("ENOTDIR", "scandir", path);
		}

		return Array.from(node.children.keys());
	}

  /**
   * Remove file
   */
	public unlinkSync(path: string): void {
		const normalized = normalizePath(path);
		const parentPath = getParentPath(normalized);
		const basename = getBasename(normalized);

		const parent = this.getNode(parentPath);

		if (parent?.type !== "directory") {
			throw createNodeError("ENOENT", "unlink", path);
		}

		const node = parent.children.get(basename);

		if (!node) {
			throw createNodeError("ENOENT", "unlink", path);
		}

		if (node.type !== "file") {
			throw createNodeError("EISDIR", "unlink", path);
		}

		parent.children.delete(basename);

    // Notify watchers
		this.notifyWatchers(normalized, "rename");
    // Emit delete event for worker sync
		this.emit("delete", normalized);
	}

  /**
   * Remove directory (must be empty)
   */
	public rmdirSync(path: string): void {
		const normalized = normalizePath(path);
		const parentPath = getParentPath(normalized);
		const basename = getBasename(normalized);

		if (!basename) {
			throw new Error(`EPERM: operation not permitted, '${path}'`);
		}

		const parent = this.getNode(parentPath);

		if (parent?.type !== "directory") {
			throw createNodeError("ENOENT", "rmdir", path);
		}

		const node = parent.children.get(basename);

		if (!node) {
			throw createNodeError("ENOENT", "rmdir", path);
		}

		if (node.type !== "directory") {
			throw createNodeError("ENOTDIR", "rmdir", path);
		}

		if (node.children.size > 0) {
			throw createNodeError("ENOTEMPTY", "rmdir", path);
		}

		parent.children.delete(basename);
	}

  /**
   * Rename/move file or directory
   */
	public renameSync(oldPath: string, newPath: string): void {
		const normalizedOld = normalizePath(oldPath);
		const normalizedNew = normalizePath(newPath);

		const oldParentPath = getParentPath(normalizedOld);
		const oldBasename = getBasename(normalizedOld);
		const newParentPath = getParentPath(normalizedNew);
		const newBasename = getBasename(normalizedNew);

		const oldParent = this.getNode(oldParentPath);

		if (oldParent?.type !== "directory") {
			throw createNodeError("ENOENT", "rename", oldPath);
		}

		const node = oldParent.children.get(oldBasename);

		if (!node) {
			throw createNodeError("ENOENT", "rename", oldPath);
		}

		const newParent = this.ensureDirectory(newParentPath);

		oldParent.children.delete(oldBasename);
		newParent.children.set(newBasename, node);

    // Notify watchers
		this.notifyWatchers(normalizedOld, "rename");
		this.notifyWatchers(normalizedNew, "rename");
	}

  /**
   * Read file with optional options parameter
   */
	public readFile(
		path: string,
		optionsOrCallback?: { "encoding"?: string } | ((err: Error | null, data?: Uint8Array | string) => void),
		callback?: (err: Error | null, data?: Uint8Array | string) => void
	): void {
		const actualCallback = typeof optionsOrCallback === "function"
			? optionsOrCallback
			: callback;
		const options = typeof optionsOrCallback === "object"
			? optionsOrCallback
			: undefined;

		try {
			const data = options?.encoding
				? this.readFileSync(path, options.encoding as "utf8")
				: this.readFileSync(path);

			if (actualCallback) {
				setTimeout(function() {
					actualCallback(null, data);
				}, 0);
			}
		} catch (err) {
			if (actualCallback) {
				setTimeout(function() {
					actualCallback(err as Error);
				}, 0);
			}
		}
	}

  /**
   * Async stat
   */
	public stat(path: string, callback: (err: Error | null, stats?: Stats) => void): void {
		try {
			const stats = this.statSync(path);

			setTimeout(function() {
				callback(null, stats);
			}, 0);
		} catch (err) {
			setTimeout(function() {
				callback(err as Error);
			}, 0);
		}
	}

  /**
   * Async lstat
   */
	public lstat(path: string, callback: (err: Error | null, stats?: Stats) => void): void {
		this.stat(path, callback);
	}

  /**
   * Async readdir
   */
	public readdir(
		path: string,
		optionsOrCallback?: { "withFileTypes"?: boolean } | ((err: Error | null, files?: string[]) => void),
		callback?: (err: Error | null, files?: string[]) => void
	): void {
		const actualCallback = typeof optionsOrCallback === "function"
			? optionsOrCallback
			: callback;

		try {
			const files = this.readdirSync(path);

			if (actualCallback) {
				setTimeout(function() {
					actualCallback(null, files);
				}, 0);
			}
		} catch (err) {
			if (actualCallback) {
				setTimeout(function() {
					actualCallback(err as Error);
				}, 0);
			}
		}
	}

  /**
   * Async realpath
   */
	public realpath(path: string, callback: (err: Error | null, resolvedPath?: string) => void): void {
		try {
			const resolved = this.realpathSync(path);

			setTimeout(function() {
				callback(null, resolved);
			}, 0);
		} catch (err) {
			setTimeout(function() {
				callback(err as Error);
			}, 0);
		}
	}

  /**
   * Sync realpath - in our VFS, just normalize the path
   */
	public realpathSync(path: string): string {
		const normalized = normalizePath(path);

		if (!this.existsSync(normalized)) {
			throw createNodeError("ENOENT", "realpath", path);
		}

		return normalized;
	}

  /**
   * Watch for file changes
   */
	public watch(
		filename: string,
		optionsOrListener?: { "persistent"?: boolean; "recursive"?: boolean; "encoding"?: string } | WatchListener,
		listener?: WatchListener
	): FSWatcher {
		const normalized = normalizePath(filename);

    // Parse arguments
		let options: { "persistent"?: boolean; "recursive"?: boolean } = {};
		let actualListener: WatchListener | undefined;

		if (typeof optionsOrListener === "function") {
			actualListener = optionsOrListener;
		} else if (optionsOrListener) {
			options = optionsOrListener;
			actualListener = listener;
		} else {
			actualListener = listener;
		}

    // Create watcher entry
		const entry: WatcherEntry = {
			"listener": actualListener || function() {
				// (a watch with no listener has no one to tell)
			},
			"recursive": options.recursive || false,
			"closed": false
		};

    // Add to watchers map
		if (!this.watchers.has(normalized)) {
			this.watchers.set(normalized, new Set());
		}

		this.watchers.get(normalized).add(entry);

    // Return FSWatcher interface
		const watcher: FSWatcher = {
			"close": () => {
				entry.closed = true;
				const watcherSet = this.watchers.get(normalized);

				if (watcherSet) {
					watcherSet.delete(entry);
					if (watcherSet.size === 0) {
						this.watchers.delete(normalized);
					}
				}
			},
			"ref": () => watcher,
			"unref": () => watcher
		};

		return watcher;
	}

  /**
   * Access check - in our VFS, always succeeds if file exists
   */
	public accessSync(path: string, mode?: number): void {
		if (!this.existsSync(path)) {
			throw createNodeError("ENOENT", "access", path);
		}
	}

  /**
   * Async access
   */
	public access(path: string, modeOrCallback?: number | ((err: Error | null) => void), callback?: (err: Error | null) => void): void {
		const actualCallback = typeof modeOrCallback === "function"
			? modeOrCallback
			: callback;

		try {
			this.accessSync(path);
			if (actualCallback) {
				setTimeout(actualCallback, 0, null);
			}
		} catch (err) {
			if (actualCallback) {
				setTimeout(function() {
					actualCallback(err as Error);
				}, 0);
			}
		}
	}

  /**
   * Copy file
   */
	public copyFileSync(src: string, dest: string): void {
		const content = this.readFileSync(src);

		this.writeFileSync(dest, content);
	}

  /**
   * Create read stream - simplified implementation
   */
	public createReadStream(path: string): {
		"on": (event: string, cb: (...args: unknown[]) => void) => void;
		"pipe": (dest: unknown) => unknown;
	} {
		const listeners: Record<string, ((...args: unknown[]) => void)[]> = {};

		const stream = {
			"on": function(event: string, cb: (...args: unknown[]) => void) {
				if (!listeners[event]) {
					listeners[event] = [];
				}

				listeners[event].push(cb);

				return stream;
			},
			"pipe": function(dest: unknown) {
				return dest;
			}
		};

    // Emit data asynchronously
		setTimeout(() => {
			try {
				const data = this.readFileSync(path);

				listeners["data"]?.forEach(function(cb) {
					cb(data);
				});
				listeners["end"]?.forEach(function(cb) {
					cb();
				});
			} catch (err) {
				listeners["error"]?.forEach(function(cb) {
					cb(err);
				});
			}
		}, 0);

		return stream;
	}

  /**
   * Create write stream - simplified implementation
   */
	public createWriteStream(path: string): {
		"write": (data: string | Uint8Array) => boolean;
		"end": (data?: string | Uint8Array) => void;
		"on": (event: string, cb: (...args: unknown[]) => void) => void;
	} {
		const chunks: Uint8Array[] = [];
		const listeners: Record<string, ((...args: unknown[]) => void)[]> = {};
		const encoder = new TextEncoder();

		return {
			"write": function(data: string | Uint8Array): boolean {
				const chunk = typeof data === "string"
					? encoder.encode(data)
					: data;

				chunks.push(chunk);

				return true;
			},
			"end": (data?: string | Uint8Array): void => {
				if (data) {
					const chunk = typeof data === "string"
						? encoder.encode(data)
						: data;

					chunks.push(chunk);
				}

        // Combine chunks
				const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
				const combined = new Uint8Array(totalLength);
				let offset = 0;

				for (const chunk of chunks) {
					combined.set(chunk, offset);
					offset += chunk.length;
				}

				this.writeFileSync(path, combined);
				listeners["finish"]?.forEach(function(cb) {
					cb();
				});
				listeners["close"]?.forEach(function(cb) {
					cb();
				});
			},
			"on": function(event: string, cb: (...args: unknown[]) => void) {
				if (!listeners[event]) {
					listeners[event] = [];
				}

				listeners[event].push(cb);

				return this;
			}
		};
	}

  /**
   * Emit event to listeners
   */
	private emit(event: "change", path: string, content: string): void;
	private emit(event: "delete", path: string): void;
	private emit(event: string, ...args: unknown[]): void {
		const listeners = this.eventListeners.get(event);

		if (listeners) {
			for (const listener of listeners) {
				try {
					(listener as (...args: unknown[]) => void)(...args);
				} catch (err) {
					console.error("Error in VFS event listener:", err);
				}
			}
		}
	}

	private serializeNode(path: string, node: FSNode, files: VFSFileEntry[]): void {
		if (node.type === "file") {
      // Encode binary content as base64
			let content = "";

			if (node.content && node.content.length > 0) {
				content = uint8ToBase64(node.content);
			}

			files.push({ "path": path, "type": "file", "content": content });
		} else if (node.type === "directory") {
			files.push({ "path": path, "type": "directory" });
			if (node.children) {
				for (const [name, child] of node.children) {
					const childPath = path === "/"
						? `/${name}`
						: `${path}/${name}`;

					this.serializeNode(childPath, child, files);
				}
			}
		}
	}

  /**
   * Internal write that optionally emits events
   */
	private writeFileSyncInternal(path: string, data: string | Uint8Array, emitEvent: boolean): void {
		const normalized = normalizePath(path);
		const parentPath = getParentPath(normalized);
		const basename = getBasename(normalized);

		if (!basename) {
			throw new Error(`EISDIR: illegal operation on a directory, '${path}'`);
		}

		const parent = this.ensureDirectory(parentPath);
		const existed = parent.children.has(basename);

		const content = typeof data === "string"
			? this.encoder.encode(data)
			: data;

		parent.children.set(basename, {
			"type": "file",
			"content": content,
			"mtime": Date.now()
		});

		if (emitEvent) {
      // Notify watchers
			this.notifyWatchers(normalized, existed ? "change" : "rename");
      // Emit change event for worker sync
			this.emit("change", normalized, typeof data === "string"
				? data
				: this.decoder.decode(data));
		}
	}

  /**
   * Get node at path, returns undefined if not found
   */
	private getNode(path: string): FSNode | undefined {
		const segments = getPathSegments(path);
		let current = this.root;

		for (const segment of segments) {
			if (current.type !== "directory" || !current.children) {
				return undefined;
			}

			const child = current.children.get(segment);

			if (!child) {
				return undefined;
			}

			current = child;
		}

		return current;
	}

  /**
   * Get or create directory at path (for mkdir -p behavior)
   */
	private ensureDirectory(path: string): FSNode {
		const segments = getPathSegments(path);
		let current = this.root;

		for (const segment of segments) {
			if (!current.children) {
				current.children = new Map();
			}

			let child = current.children.get(segment);

			if (!child) {
				child = {
					"type": "directory",
					"children": new Map(),
					"mtime": Date.now()
				};
				current.children.set(segment, child);
			} else if (child.type !== "directory") {
				throw new Error(`ENOTDIR: not a directory, '${path}'`);
			}

			current = child;
		}

		return current;
	}

  /**
   * Notify watchers of file changes
   */
	private notifyWatchers(path: string, eventType: WatchEventType): void {
		const normalized = normalizePath(path);
		const basename = getBasename(normalized);

    // Check direct watchers on this file
		const directWatchers = this.watchers.get(normalized);

		if (directWatchers) {
			for (const entry of directWatchers) {
				if (!entry.closed) {
					callWatcher(entry, eventType, basename);
				}
			}
		}

    // Check parent directory watchers (recursive and non-recursive)
		let currentPath = getParentPath(normalized);
		let relativePath = basename;

		while (currentPath) {
			const parentWatchers = this.watchers.get(currentPath);

			if (parentWatchers) {
				for (const entry of parentWatchers) {
					if (!entry.closed) {
            // Non-recursive watchers only get notified for direct children
						const isDirectChild = getParentPath(normalized) === currentPath;

						if (entry.recursive || isDirectChild) {
							callWatcher(entry, eventType, relativePath);
						}
					}
				}
			}

			if (currentPath === "/") {
				break;
			}

			relativePath = getBasename(currentPath) + "/" + relativePath;
			currentPath = getParentPath(currentPath);
		}
	}
}
