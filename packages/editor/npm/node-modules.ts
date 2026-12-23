import { isEntry } from "@brianjenkins94/util/env";
import { constants, IndexFS, Inode } from "@zenfs/core";

// (an error as Node's file system throws it: ZenFS's own helper is a dependency's, which isn't the editor's)
function failed(code: string, errno: number, message: string): Error {
	return Object.assign(new Error(`${code}: ${message}`), { "code": code, "errno": errno });
}

// (what isn't here, as an Error with no stack, made without capturing one: ZenFS stats each path it resolves here twice
// and catches each miss, and ESLint's config resolves tens of thousands that miss)
function missing(path: string): Error {
	return Object.assign(Object.create(Error.prototype) as Error, {
		"message": `ENOENT: ${path} isn't in a run's node_modules.`,
		"code": "ENOENT",
		"errno": 2,
		"path": path
	});
}

const readOnly = () => failed("EROFS", 30, "A run's node_modules only reads.");

// A package's file's bytes, by its path in the package, asked for as it's first read.
export type Contents = (path: string) => Uint8Array;

// A run's node_modules, which only reads: each package placed in it is a list of its files, whose bytes are asked for
// as each is first read, so a stat is a lookup and a read is a copy.
export class NodeModules extends IndexFS {
	private readonly "files" = new Map<string, Uint8Array>();
	private readonly "unread" = new Map<string, [Contents, string]>();

	public constructor() {
		super(0x6E6F646D, "node_modules");
		this.attributes.set("no_write");
		this.index.set("/", this.inodeOf(constants.S_IFDIR | 0o755, 0));
	}

	// A package's files, by their paths in it, with their sizes, at a path here: what was there is replaced.
	public place(at: string, files: Map<string, number>, contents: Contents): void {
		if (this.index.has(at)) {
			for (const path of [
				...this.index.keys()
			].filter((each) => each === at || each.startsWith(at + "/"))) {
				this.index.delete(path);
				this.files.delete(path);
				this.unread.delete(path);
			}
		}

		this.directory(at);

		for (const [path, size] of files) {
			const file = `${at}/${path}`;

			this.directory(file.slice(0, file.lastIndexOf("/")));
			this.index.set(file, this.inodeOf(constants.S_IFREG | 0o644, size));
			this.unread.set(file, [contents, path]);
		}
	}

	// A folder, and those it's in.
	public directory(path: string): void {
		if (path === "" || this.index.has(path)) {
			return;
		}

		this.directory(path.slice(0, path.lastIndexOf("/")) || "/");
		this.index.set(path, this.inodeOf(constants.S_IFDIR | 0o755, 0));
	}

	public override statSync(path: string): Inode {
		const inode = this.index.get(path);

		if (inode === undefined) {
			throw missing(path);
		}

		return new Inode(inode);
	}

	public override readSync(path: string, buffer: Uint8Array, start: number, end: number): number {
		if (this.unread.has(path)) {
			const [contents, inPackage] = this.unread.get(path);

			this.files.set(path, contents(inPackage));
			this.unread.delete(path);
		}

		const bytes = this.files.get(path);

		if (bytes === undefined) {
			throw missing(path);
		}

		const read = bytes.subarray(start, end);

		buffer.set(read);

		return read.length;
	}

	/* eslint-disable ts/class-methods-use-this, ts/require-await, ts/naming-convention -- ZenFS's FileSystem names these, and
	makes half of them async: a mount that only reads refuses each write */
	public override async stat(path: string): Promise<Inode> {
		return this.statSync(path);
	}

	public override async read(path: string, buffer: Uint8Array, start: number, end: number): Promise<number> {
		return this.readSync(path, buffer, start, end);
	}

	public override writeSync(): number {
		throw readOnly();
	}

	public override async write(): Promise<number> {
		throw readOnly();
	}

	protected override _createSync(): void {
		throw readOnly();
	}

	protected override async _create(): Promise<void> {
		throw readOnly();
	}

	protected override removeSync(): void {
		throw readOnly();
	}

	protected override async remove(): Promise<void> {
		throw readOnly();
	}
	/* eslint-enable ts/class-methods-use-this, ts/require-await, ts/naming-convention */

	private inodeOf(mode: number, size: number): Inode {
		const id = this.index._alloc();

		return new Inode({
			"ino": id,
			"data": id + 1n,
			"mode": mode,
			"size": size,
			"nlink": 1
		});
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { fs, vfs } = await import("@zenfs/core");

	const modules = new NodeModules();
	const text = (value: string) => new TextEncoder().encode(value);
	const asked: string[] = [];

	// (a package's files placed as their sizes, each file's bytes given as it's asked for)
	function place(at: string, files: Map<string, Uint8Array>) {
		modules.place(at, new Map([...files].map(([path, bytes]) => [path, bytes.length])), function(path) {
			asked.push(`${at}/${path}`);

			return files.get(path);
		});
	}

	vfs.mount("/node_modules", modules);

	try {
		// A package placed is read as files are, and its folders listed.
		place("/ms", new Map([
			[
				"package.json",
				text("{\"version\":\"2.1.3\"}")
			],
			[
				"lib/index.js",
				text("module.exports = 1;")
			]
		]));
		place("/eslint/node_modules/ajv", new Map([
			[
				"package.json",
				text("{\"version\":\"6.12.6\"}")
			]
		]));
		assert.equal(fs.readFileSync("/node_modules/ms/lib/index.js", "utf8"), "module.exports = 1;");
		assert.equal(fs.statSync("/node_modules/ms/lib").isDirectory(), true);
		assert.deepEqual(fs.readdirSync("/node_modules").sort(), ["eslint", "ms"]);
		assert.equal(JSON.parse(fs.readFileSync("/node_modules/eslint/node_modules/ajv/package.json", "utf8")).version, "6.12.6");
		assert.equal(fs.existsSync("/node_modules/ms/index.js"), false);
		assert.equal(fs.statSync("/node_modules/ms/lib/index.js").size, 19);

		// Only what's read is asked for, and only once.
		assert.equal(fs.readFileSync("/node_modules/ms/lib/index.js", "utf8"), "module.exports = 1;");
		assert.deepEqual(asked.sort(), ["/eslint/node_modules/ajv/package.json", "/ms/lib/index.js"]);

		// Placed again, it's replaced whole, and nothing else can be written.
		place("/ms", new Map([
			[
				"package.json",
				text("{\"version\":\"2.1.2\"}")
			]
		]));
		assert.equal(fs.existsSync("/node_modules/ms/lib/index.js"), false);
		assert.throws(function() {
			fs.writeFileSync("/node_modules/ms/index.js", "");
		}, { "code": "EROFS" });
	} finally {
		vfs.umountSync("/node_modules");
	}
}
