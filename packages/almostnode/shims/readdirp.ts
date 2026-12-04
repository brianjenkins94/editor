/**
 * readdirp shim - Recursive directory reader
 * Used by some build tools for file discovery
 */

import type { Stats, VirtualFS } from "../virtual-fs";

// Global reference to VFS - set by runtime
let globalVFS: VirtualFS | null = null;

export function setVFS(vfs: VirtualFS): void {
	globalVFS = vfs;
}

export interface ReaddirpOptions {
	"root"?: string;
	"fileFilter"?: string | string[] | ((entry: EntryInfo) => boolean);
	"directoryFilter"?: string | string[] | ((entry: EntryInfo) => boolean);
	"depth"?: number;
	"type"?: "files" | "directories" | "files_directories" | "all";
	"lstat"?: boolean;
	"alwaysStat"?: boolean;
}

export interface EntryInfo {
	"path": string;
	"fullPath": string;
	"basename": string;
	"stats"?: Stats;
	"dirent"?: { "isFile": () => boolean; "isDirectory": () => boolean; "name": string };
}

function matchGlob(name: string, pattern: string): boolean {
	if (pattern === "*") {
		return true;
	}

	if (pattern.startsWith("*.")) {
		const ext = pattern.slice(1);

		return name.endsWith(ext);
	}

	if (pattern.endsWith("*")) {
		const prefix = pattern.slice(0, -1);

		return name.startsWith(prefix);
	}

	return name === pattern;
}

function matchFilter(
	entry: EntryInfo,
	filter?: string | string[] | ((entry: EntryInfo) => boolean)
): boolean {
	if (!filter) {
		return true;
	}

	if (typeof filter === "function") {
		return filter(entry);
	}

	const patterns = Array.isArray(filter)
		? filter
		: [filter];

	for (const pattern of patterns) {
		if (pattern.startsWith("!")) {
			const posPattern = pattern.slice(1);

			if (matchGlob(entry.basename, posPattern)) {
				return false;
			}
		} else if (matchGlob(entry.basename, pattern)) {
			return true;
		}
	}

	return patterns.length === 0 || patterns.every((pattern) => pattern.startsWith("!"));
}

class ReaddirpStream {
	private readonly options: ReaddirpOptions;
	private readonly root: string;
	private readonly entries: EntryInfo[] = [];
	private collected = false;
	private readonly listeners = new Map<string, ((...args: unknown[]) => void)[]>();

	public constructor(root: string, options: ReaddirpOptions = {}) {
		this.root = root;
		this.options = options;
	}

	public async *[Symbol.asyncIterator](): AsyncIterableIterator<EntryInfo> {
		for (const entry of await this.toArray()) {
			yield entry;
		}
	}

	// eslint-disable-next-line ts/require-await -- a failure rejects, as readdirp's does
	public async toArray(): Promise<EntryInfo[]> {
		this.collectOnce();

		return [...this.entries];
	}

	public on(event: string, callback: (...args: unknown[]) => void): this {
		if (event === "data") {
			setTimeout(() => {
				this.collectOnce();

				for (const entry of this.entries) {
					callback(entry);
				}

				this.emit("end");
			}, 0);
		}

		return this;
	}

	public once(event: string, callback: (...args: unknown[]) => void): this {
		const wrapper = (...args: unknown[]) => {
			callback(...args);
			this.off(event, wrapper);
		};

		return this.on(event, wrapper);
	}

	public off(event: string, callback: (...args: unknown[]) => void): this {
		const handlers = this.listeners.get(event);

		if (handlers) {
			const index = handlers.indexOf(callback);

			if (index !== -1) {
				handlers.splice(index, 1);
			}
		}

		return this;
	}

	private collectOnce(): void {
		if (!this.collected) {
			this.collect(this.root, 0);
			this.collected = true;
		}
	}

	private collect(dir: string, depth: number, relativePath = ""): void {
		if (!globalVFS) {
			return;
		}

		if (this.options.depth !== undefined && depth > this.options.depth) {
			return;
		}

		try {
			const entries = globalVFS.readdirSync(dir);

			for (const name of entries) {
				try {
					this.collectEntry(dir, name, depth, relativePath);
				} catch {
					// (an entry that can't be stat'd is skipped)
				}
			}
		} catch {
			// (a directory that can't be read is skipped)
		}
	}

	private collectEntry(dir: string, name: string, depth: number, relativePath: string): void {
		const fullPath = dir === "/"
			? "/" + name
			: dir + "/" + name;
		const relPath = relativePath
			? relativePath + "/" + name
			: name;

		const stats = globalVFS.statSync(fullPath);
		const isDir = stats.isDirectory();

		const entry: EntryInfo = {
			"path": relPath,
			"fullPath": fullPath,
			"basename": name,
			"stats": this.options.alwaysStat ? stats : undefined,
			"dirent": {
				"isFile": () => !isDir,
				"isDirectory": () => isDir,
				"name": name
			}
		};

		const type = this.options.type || "files";

		if (isDir) {
			if (!matchFilter(entry, this.options.directoryFilter)) {
				return;
			}

			if (type === "directories" || type === "files_directories" || type === "all") {
				this.entries.push(entry);
			}

			this.collect(fullPath, depth + 1, relPath);
		} else if (type === "files" || type === "files_directories" || type === "all") {
			if (matchFilter(entry, this.options.fileFilter)) {
				this.entries.push(entry);
			}
		}
	}

	private emit(event: string, ...args: unknown[]): void {
		const handlers = this.listeners.get(event);

		if (handlers) {
			for (const handler of handlers) {
				handler(...args);
			}
		}
	}
}

/**
 * Read directory recursively
 */
export function readdirp(root: string, options?: ReaddirpOptions): ReaddirpStream {
	return new ReaddirpStream(root, options);
}

// Promise-based helper
export async function readdirpPromise(root: string, options?: ReaddirpOptions): Promise<EntryInfo[]> {
	const stream = new ReaddirpStream(root, options);

	return stream.toArray();
}

export default readdirp;
export { ReaddirpStream };
