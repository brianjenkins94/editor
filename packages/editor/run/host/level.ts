import type { WorkspaceChange } from "../../shared/workspace-changes";
import { isEntry } from "@brianjenkins94/util/env";
import * as zenfs from "@zenfs/core";

// What's at a path now, as one side tells the other: nothing, a folder, a link, or a file and its bytes. `fresh` is a
// folder made where something was deleted, so what the other side has there goes first.
export type Entry = { "path": string } & ({ "gone": true } | { "folder": true; "fresh"?: true } | { "link": string } | { "bytes": Uint8Array; "mode": number; "mtimeMs": number });

export type Leveling = { "entries": Entry[]; "seq": number } | { "heard": number };

export interface Level {
	"changed": (changes: WorkspaceChange[]) => void;
	"tell": () => void;
	"heard": (message: Leveling) => void;
	// (whether a file was busy, being read or written, so it's to be told or kept once it isn't)
	"waits": () => boolean;
}

type Files = typeof zenfs.fs;

const isFolder = (fs: Files, path: string): boolean => fs.lstatSync(path, { "throwIfNoEntry": false })?.isDirectory() === true;
const under = (path: string, folder: string): boolean => path.startsWith(folder + "/");

function read(fs: Files, path: string, fresh: boolean): Entry {
	const stats = fs.lstatSync(path, { "throwIfNoEntry": false });

	if (stats === undefined) {
		return { "path": path, "gone": true };
	}

	if (stats.isSymbolicLink()) {
		return {
			"path": path,
			"link": fs.readlinkSync(path)
		};
	}

	if (stats.isDirectory()) {
		return {
			"path": path,
			"folder": true,
			...fresh
				? { "fresh": true }
				: {}
		};
	}

	return {
		"path": path,
		"bytes": new Uint8Array(fs.readFileSync(path)),
		"mode": stats.mode & 0o777,
		"mtimeMs": stats.mtimeMs
	};
}

const isBusy = (error: unknown): boolean => (error as { "code"?: string }).code === "EAGAIN";

// (one that went between its change and now is said to be gone)
function entryOf(fs: Files, path: string, fresh = false): Entry | { "path": string; "busy": true } {
	try {
		return read(fs, path, fresh);
	} catch (error) {
		if ((error as { "code"?: string }).code === "ENOENT") {
			return { "path": path, "gone": true };
		}

		if (isBusy(error)) {
			return { "path": path, "busy": true };
		}

		throw error;
	}
}

// (none, if it went as the rest was told: its own change says so)
function namesIn(fs: Files, path: string): string[] | "busy" {
	try {
		return isFolder(fs, path)
			? fs.readdirSync(path)
			: [];
	} catch (error) {
		if (isBusy(error)) {
			return "busy";
		}

		throw error;
	}
}

function *entriesUnder(fs: Files, path: string, fresh: boolean): Generator<ReturnType<typeof entryOf>> {
	const entry = entryOf(fs, path, fresh);
	const names = "folder" in entry
		? namesIn(fs, path)
		: [];

	if (names === "busy") {
		yield { "path": path, "busy": true };

		return;
	}

	yield entry;

	for (const name of names) {
		yield* entriesUnder(fs, `${path}/${name}`, false);
	}
}

function remove(fs: Files, path: string, kept: (path: string) => boolean): void {
	if (!kept(path)) {
		fs.rmSync(path, { "recursive": true, "force": true });

		return;
	}

	if (fs.lstatSync(path, { "throwIfNoEntry": false })?.isDirectory() === true) {
		for (const name of fs.readdirSync(path)) {
			remove(fs, `${path}/${name}`, kept);
		}
	}
}

// (a folder where a file is in its way, or the other way round, takes its place)
function clear(fs: Files, path: string, folder: boolean): void {
	const stats = fs.lstatSync(path, { "throwIfNoEntry": false });

	if (stats !== undefined && (stats.isSymbolicLink() || stats.isDirectory() !== folder)) {
		fs.rmSync(path, { "recursive": true, "force": true });
	}
}

function write(fs: Files, entry: Exclude<Entry, { "gone": true }>): void {
	const { path } = entry;

	fs.mkdirSync(path.slice(0, path.lastIndexOf("/")) || "/", { "recursive": true });

	if ("folder" in entry) {
		clear(fs, path, true);
		fs.mkdirSync(path, { "recursive": true });
	} else if ("link" in entry) {
		fs.rmSync(path, { "recursive": true, "force": true });
		fs.symlinkSync(entry.link, path);
	} else {
		clear(fs, path, false);
		fs.writeFileSync(path, entry.bytes, { "mode": entry.mode });
		fs.utimesSync(path, entry.mtimeMs / 1000, entry.mtimeMs / 1000);
	}
}

// One side of two copies of the same folders, kept level by path (D-51). What changed here is told as it is when it's
// told, not as each change was, so a path told twice comes to the same. A side that `stands` is the editor's: a path it
// changed that the other side hasn't heard of yet stays as it has it, and the other takes that as it comes.
export function level(send: (message: Leveling, transfer: Transferable[]) => void, stands: boolean, failed: (path: string, error: unknown) => void, fs: Files = zenfs.fs): Level {
	// (what changed here since it was last told: whether it was made, so a folder is told with all that's in it, and
	// whether what was there was deleted, so nothing the other side has there is kept)
	let dirty = new Map<string, { "made": boolean; "deleted": boolean }>();
	const unheard = new Map<string, { "seq": number; "deleted": boolean }>();
	// (what the other side told of a file that was busy here, until it's kept or told again)
	const late = new Map<string, Entry>();
	let seq = 0;
	let applying = false;

	const ours = (path: string): boolean => {
		if (dirty.has(path) || unheard.has(path)) {
			return true;
		}

		for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) {
			const folder = path.slice(0, at);
			const claims = [
				dirty.get(folder),
				unheard.get(folder)
			].filter((each) => each !== undefined);

			if (claims.length > 0 && (claims.some((each) => each.deleted) || !isFolder(fs, folder))) {
				return true;
			}
		}

		return false;
	};

	const holdsOurs = (path: string): boolean => (dirty.size > 0 || unheard.size > 0) && (ours(path) || [
		...dirty.keys(),
		...unheard.keys()
	].some((each) => under(each, path)));

	function post(entries: Entry[]): void {
		seq += 1;

		if (stands) {
			for (const entry of entries) {
				unheard.set(entry.path, { "seq": seq, "deleted": "gone" in entry || "fresh" in entry });
			}
		}

		send({ "entries": entries, "seq": seq }, entries.flatMap((entry) => ("bytes" in entry
			? [entry.bytes.buffer as ArrayBuffer]
			: [])));
	}

	function apply(entry: Entry): void {
		const { path } = entry;

		if ("gone" in entry || "fresh" in entry) {
			remove(fs, path, stands
				? holdsOurs
				: () => false);
		}

		if (!("gone" in entry) && !(stands && ("folder" in entry
			? ours(path)
			: holdsOurs(path)))) {
			write(fs, entry);
		}
	}

	function keep(entries: Iterable<Entry>): void {
		applying = true;

		for (const entry of entries) {
			try {
				apply(entry);
			} catch (error) {
				if (isBusy(error)) {
					late.set(entry.path, entry);
				} else {
					failed(entry.path, error);
				}
			}
		}

		applying = false;
	}

	function keepLate(): void {
		const entries = [...late.values()];

		late.clear();
		keep(entries);
	}

	return {
		"waits": () => dirty.size > 0 || late.size > 0,
		"changed": function(changes) {
			if (applying) {
				return;
			}

			for (const { path, type } of changes) {
				const before = dirty.get(path);

				dirty.set(path, {
					"made": type === "added" || (type === "changed" && before?.made === true),
					"deleted": type === "deleted" || before?.deleted === true
				});
			}
		},
		"tell": function() {
			keepLate();

			if (dirty.size === 0) {
				return;
			}

			const told = dirty;

			dirty = new Map();

			const entries: Entry[] = [];
			const whole: string[] = [];
			const add = (entry: ReturnType<typeof entryOf>) => {
				if ("busy" in entry) {
					dirty.set(entry.path, told.get(entry.path) ?? { "made": true, "deleted": false });
				} else {
					entries.push(entry);
				}
			};

			// (a folder comes before what's in it, which is told with it when the folder is new)
			for (const path of [
				...told.keys()
			].sort()) {
				const { made, deleted } = told.get(path);

				if (whole.some((folder) => under(path, folder))) {
					continue;
				}

				const entry = entryOf(fs, path, deleted);

				if (made && "folder" in entry) {
					whole.push(path);
					// (one at a time: a folder can hold more than a call takes arguments)
					for (const each of entriesUnder(fs, path, deleted)) {
						add(each);
					}
				} else {
					add(entry);
				}
			}

			if (entries.length > 0) {
				post(entries);
			}
		},
		"heard": function(message) {
			if ("heard" in message) {
				for (const [path, at] of unheard) {
					if (at.seq <= message.heard) {
						unheard.delete(path);
					}
				}

				return;
			}

			for (const { path } of message.entries) {
				for (const each of [...late.keys()].filter((each) => each === path || under(each, path))) {
					late.delete(each);
				}
			}

			keep(message.entries);

			if (!stands) {
				send({ "heard": message.seq }, []);
			}
		}
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { watchWorkspaceStore } = await import("../../shared/workspace-changes");

	// Two copies, the editor's and the run host's, each on a store of its own, as two processes have them, and what each
	// has said that the other hasn't heard yet.
	function copies() {
		const said: Record<"editor" | "host", Leveling[]> = { "editor": [], "host": [] };

		for (const name of ["editor", "host"]) {
			if (zenfs.defaultContext.mounts.has("/" + name)) {
				zenfs.vfs.umountSync("/" + name);
			}

			zenfs.fs.mkdirSync("/" + name, { "recursive": true });
			zenfs.vfs.mount("/" + name, zenfs.resolveMountConfigSync({ "backend": zenfs.InMemory, "label": name }));
		}

		const side = (name: "editor" | "host") => {
			const { fs } = zenfs.bindContext({ "root": "/" + name });
			const side = level((message) => {
				said[name].push(structuredClone(message));
			}, name === "editor", function(_path, error) {
				throw error;
			}, fs as unknown as Files);

			watchWorkspaceStore(zenfs.defaultContext.mounts.get("/" + name), "", () => undefined, undefined, side.changed);

			return { ...side, "fs": fs as unknown as Files };
		};

		const editor = side("editor");
		const host = side("host");

		// (what each has said until now is heard, in the order it said it)
		function exchange(): void {
			editor.tell();
			host.tell();

			for (const message of said.editor.splice(0)) {
				host.heard(message);
			}

			for (const message of said.host.splice(0)) {
				editor.heard(message);
			}
		}

		return {
			"editor": editor,
			"host": host,
			"exchange": exchange,
			// (until neither has more to say)
			"settle": function() {
				do {
					exchange();
				} while (said.editor.length > 0 || said.host.length > 0 || editor.waits() || host.waits());

				const listed = ({ fs }: typeof editor) => [
					...entriesUnder(fs, "/workspace", false)
				].map((entry) => ("bytes" in entry
					? {
							...entry,
							"bytes": new TextDecoder().decode(entry.bytes),
							"mtimeMs": Math.round(entry.mtimeMs)
						}
					: entry)).sort((a, b) => (a.path < b.path
					? -1
					: 1));
				const [ofEditor, ofHost] = [
					listed(editor),
					listed(host)
				];

				assert.deepEqual(ofHost, ofEditor);

				return Object.fromEntries(ofEditor.map((entry) => [
					entry.path.slice("/workspace/".length),
					"bytes" in entry
						? entry.bytes
						: "link" in entry
							? "-> " + entry.link
							: "/"
				]));
			}
		};
	}

	// What's changed on either side reaches the other.
	{
		const { editor, host, settle } = copies();

		editor.fs.mkdirSync("/workspace/src", { "recursive": true });
		editor.fs.writeFileSync("/workspace/src/main.ts", "one");
		assert.deepEqual(settle(), { "": "/", "src": "/", "src/main.ts": "one" });

		editor.fs.writeFileSync("/workspace/src/main.ts", "two");
		host.fs.mkdirSync("/workspace/dist/assets", { "recursive": true });
		host.fs.writeFileSync("/workspace/dist/assets/a.js", "built");
		host.fs.symlinkSync("/workspace/src", "/workspace/linked");
		assert.deepEqual(settle(), {
			"": "/",
			"dist": "/",
			"dist/assets": "/",
			"dist/assets/a.js": "built",
			"linked": "-> /workspace/src",
			"src": "/",
			"src/main.ts": "two"
		});

		// A folder moved takes what's in it, and one made again where it was has only what's new.
		host.fs.renameSync("/workspace/dist", "/workspace/old");
		host.fs.mkdirSync("/workspace/dist");
		host.fs.writeFileSync("/workspace/dist/b.js", "again");
		editor.fs.rmSync("/workspace/linked");
		assert.deepEqual(settle(), {
			"": "/",
			"dist": "/",
			"dist/b.js": "again",
			"old": "/",
			"old/assets": "/",
			"old/assets/a.js": "built",
			"src": "/",
			"src/main.ts": "two"
		});
	}

	// A file still being written, or read, waits until it isn't, on either side, and nothing else waits with it.
	{
		const { editor, host, exchange, settle } = copies();

		editor.fs.mkdirSync("/workspace", { "recursive": true });
		editor.fs.writeFileSync("/workspace/read.txt", "one");
		settle();

		editor.fs.writeFileSync("/workspace/written.txt", "");
		host.fs.writeFileSync("/workspace/read.txt", "two");

		const file = await editor.fs.promises.open("/workspace/written.txt", "r+");
		const read = await editor.fs.promises.open("/workspace/read.txt", "r");
		const using = [file.write("x".repeat(100_000)), read.read(new Uint8Array(3))];

		while ("bytes" in entryOf(editor.fs, "/workspace/written.txt")) {
			await Promise.resolve();
		}

		editor.fs.writeFileSync("/workspace/beside.txt", "b");
		exchange();
		assert.equal(host.fs.readFileSync("/workspace/beside.txt", "utf8"), "b");
		assert.equal(editor.fs.readFileSync("/workspace/read.txt", "utf8"), "one");
		await Promise.all(using);
		assert.equal(settle()["written.txt"].length, 100_000);
		assert.equal(editor.fs.readFileSync("/workspace/read.txt", "utf8"), "two");
		assert.equal(host.fs.readFileSync("/workspace/beside.txt", "utf8"), "b");

		// (and so does a folder something is being put in, told whole as it's new)
		editor.fs.mkdirSync("/workspace/folder");

		const putting = editor.fs.promises.writeFile("/workspace/folder/in.txt", "in");

		while (namesIn(editor.fs, "/workspace/folder") !== "busy") {
			await Promise.resolve();
		}

		exchange();
		assert.equal(host.fs.existsSync("/workspace/folder"), false);
		await putting;
		assert.equal(settle()["folder/in.txt"], "in");
	}

	// Where both changed something before hearing of the other's, the editor's stands, and what the two didn't both change is kept.
	{
		const { editor, host, settle } = copies();

		editor.fs.mkdirSync("/workspace/src", { "recursive": true });
		editor.fs.writeFileSync("/workspace/src/main.ts", "one");
		settle();

		host.fs.writeFileSync("/workspace/src/main.ts", "the program's");
		editor.fs.writeFileSync("/workspace/src/main.ts", "the person's");
		editor.fs.mkdirSync("/workspace/kept");
		editor.fs.writeFileSync("/workspace/kept/editor", "e");
		host.fs.mkdirSync("/workspace/kept");
		host.fs.writeFileSync("/workspace/kept/host", "h");
		assert.deepEqual(settle(), {
			"": "/",
			"kept": "/",
			"kept/editor": "e",
			"kept/host": "h",
			"src": "/",
			"src/main.ts": "the person's"
		});

		// (deleted by one as the other writes in it)
		editor.fs.rmSync("/workspace/kept", { "recursive": true });
		host.fs.writeFileSync("/workspace/kept/host", "more");
		host.fs.rmSync("/workspace/src", { "recursive": true });
		editor.fs.writeFileSync("/workspace/src/main.ts", "still the person's");
		assert.deepEqual(settle(), { "": "/", "src": "/", "src/main.ts": "still the person's" });
	}
}
