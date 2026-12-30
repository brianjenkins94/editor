import { isEntry } from "@brianjenkins94/util/env";
import { parseVirtual } from "./virtual-path";

const PREFIX = "instance:";

const instanced = (instance: string, name: string): string => `${PREFIX}${instance}:${name}`;

function ownName(instance: string, name: string): string | undefined {
	return name.startsWith(instanced(instance, ""))
		? name.slice(instanced(instance, "").length)
		: undefined;
}

export const anyInstance = (name: string): boolean => name.startsWith(PREFIX);

// The port a run serves an editor on, as packages/editor's `npm run dev` does in the editor, where the frame is that
// editor's own page: a frame of its at the same address isn't.
function servedOn(frame: Window): number | undefined {
	const at = parseVirtual(frame.location.pathname);

	return at === undefined || (frame.parent !== frame && parseVirtual(frame.parent.location.pathname)?.prefix === at.prefix)
		? undefined
		: at.port;
}

// (a served editor's is its port's, so what it keeps outlives a reload, within the editor it's served in)
function nameOf(frame: Window): string | undefined {
	const given = new URLSearchParams(frame.location.search).get("instance") ?? signingInto(frame);

	if (given !== null && given !== "" && given !== undefined) {
		return given;
	}

	const port = servedOn(frame);
	const outer = frame.parent === frame
		? undefined
		: nameOf(frame.parent);

	if (port === undefined) {
		return outer;
	}

	return outer === undefined
		? `served-${String(port)}`
		: `${outer}-served-${String(port)}`;
}

function named(): string | undefined {
	if (typeof window === "undefined") {
		return undefined;
	}

	try {
		return nameOf(window);
	} catch {
		return undefined;
	}
}

function signingInto(frame: Window): string | undefined {
	try {
		const state = new URLSearchParams(frame.location.search).get("state");

		for (const key of state === null
			? []
			: Object.keys(sessionStorage)) {
			const owner = /^instance:(.+):shell:signIn$/u.exec(key)?.[1];

			if (owner !== undefined && (JSON.parse(sessionStorage.getItem(key) ?? "{}") as { "state"?: string }).state === state) {
				return owner;
			}
		}
	} catch {
		return undefined;
	}

	return undefined;
}

export const instance = named();

const landing = typeof window === "undefined"
	? undefined
	: signingInto(window);

export function isEditorTop(): boolean {
	return window.parent === window || new URLSearchParams(location.search).get("instance") !== null || landing !== undefined || servedOn(window) !== undefined;
}

export function ownKeys(): string[] {
	const keys = Object.keys(localStorage);

	return instance === undefined
		? keys
		: keys.flatMap((key) => ownName(instance, key) ?? []);
}

// The files an instance starts with, in place of the starter: at an address of this site, as JSON, each one's text by its path.
export async function seedFiles(): Promise<Record<string, string> | undefined> {
	const seed = new URLSearchParams(location.search).get("seed");

	if (instance === undefined || seed === null) {
		return undefined;
	}

	const at = new URL(seed, location.href);

	if (at.origin !== location.origin) {
		throw new Error("An editor starts with files of its own site only.");
	}

	const answer = await fetch(at);

	if (!answer.ok) {
		throw new Error(`The files to start with answered ${String(answer.status)}.`);
	}

	return await answer.json() as Record<string, string>;
}

function isolate(name: string, factory: Pick<IDBFactory, "open" | "deleteDatabase" | "databases">, storage: Pick<Storage, "getItem" | "setItem" | "removeItem" | "clear">, entries: (store: Storage) => string[]): void {
	const { open, deleteDatabase, databases } = factory;
	const { getItem, setItem, removeItem } = storage;

	factory.open = function(database: string, version?: number): IDBOpenDBRequest {
		return open.call(this, instanced(name, database), version);
	};

	factory.deleteDatabase = function(database: string): IDBOpenDBRequest {
		return deleteDatabase.call(this, instanced(name, database));
	};

	factory.databases = async function(): Promise<IDBDatabaseInfo[]> {
		return (await databases.call(this)).flatMap((info) => {
			const own = info.name === undefined
				? undefined
				: ownName(name, info.name);

			return own === undefined
				? []
				: [
						{ ...info, "name": own }
					];
		});
	};

	storage.getItem = function(this: Storage, key: string): string | null {
		return getItem.call(this, instanced(name, key));
	};

	storage.setItem = function(this: Storage, key: string, value: string): void {
		setItem.call(this, instanced(name, key), value);
	};

	storage.removeItem = function(this: Storage, key: string): void {
		removeItem.call(this, instanced(name, key));
	};

	storage.clear = function(this: Storage): void {
		for (const key of entries(this)) {
			if (ownName(name, key) !== undefined) {
				removeItem.call(this, key);
			}
		}
	};
}

function isolateDatabaseNames(name: string, database: { "prototype": IDBDatabase }): void {
	const stored = Object.getOwnPropertyDescriptor(database.prototype, "name").get;

	Object.defineProperty(database.prototype, "name", {
		"configurable": true,
		"get": function(this: IDBDatabase): string {
			const own = stored.call(this) as string;

			return ownName(name, own) ?? own;
		}
	});
}

if (instance !== undefined) {
	isolate(instance, IDBFactory.prototype, Storage.prototype, (store) => Object.keys(store));
	isolateDatabaseNames(instance, IDBDatabase);
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// An editor a run serves is one of its own, in a window of the editor that runs it: its page is, and its frames are in it.
	const framed = (pathname: string, parent?: Window, search = ""): Window => {
		const frame = { "location": { "pathname": pathname, "search": search } } as Window;

		return Object.assign(frame, { "parent": parent ?? frame });
	};
	const outer = framed("/brianjenkins94/editor");
	const served = framed("/__virtual__/a6adb591/5173/", outer);
	const within = framed("/__virtual__/a6adb591/5173/__vscode__/host.html", framed("/__virtual__/a6adb591/5173/", served));

	assert.deepEqual([outer, served, within, framed("/__virtual__/a6adb591/5173/", framed("/", undefined, "?instance=test-1"))].map(nameOf), [undefined, "served-5173", "served-5173", "test-1-served-5173"]);
	assert.deepEqual([outer, served, within].map(servedOn), [undefined, 5173, undefined]);

	// An origin's IndexedDB and a Storage, as their prototypes are: `this` is the store.
	function origin() {
		const databases = new Map<string, number>();
		const factory = {
			"open": function(name: string, version: number) {
				databases.set(name, version);

				return name;
			},
			"deleteDatabase": function(name: string) {
				databases.delete(name);

				return name;
			},
			"databases": async function() {
				return Promise.resolve([
					...databases.keys()
				].map((name) => ({ "name": name })));
			}
		};
		const proto = {
			"getItem": function(key: string) {
				return this.items.get(key) ?? null;
			},
			"setItem": function(key: string, value: string) {
				this.items.set(key, value);
			},
			"removeItem": function(key: string) {
				this.items.delete(key);
			},
			"clear": function() {
				this.items.clear();
			}
		};

		return {
			"databases": databases,
			"factory": factory,
			"proto": proto,
			"store": Object.assign(Object.create(proto), {
				"items": new Map<string, string>()
			})
		};
	}

	const entries = (store) => [
		...store.items.keys()
	];

	// an instance's databases are its own: named apart, and the others out of sight
	{
		const { databases, factory, proto } = origin();

		databases.set("workspace-fs", 1);
		databases.set(instanced("other", "workspace-fs"), 1);
		isolate("one", factory as unknown as IDBFactory, proto, entries);

		assert.equal(factory.open("workspace-fs", 2), "instance:one:workspace-fs");
		assert.equal(databases.get("workspace-fs"), 1, "the real one untouched");
		assert.deepEqual(await factory.databases(), [
			{ "name": "workspace-fs" }
		], "only its own, as it names it");

		factory.deleteDatabase("workspace-fs");
		assert.deepEqual([
			...databases.keys()
		], ["workspace-fs", "instance:other:workspace-fs"], "deleting takes only its own");
	}

	// an instance's keys are its own, and clearing takes only them
	{
		const { factory, proto, store } = origin();

		store.items.set("shell:asideWidth", "real");
		store.items.set(instanced("other", "shell:asideWidth"), "other");
		isolate("one", factory as unknown as IDBFactory, proto, entries);

		assert.equal(store.getItem("shell:asideWidth"), null, "the real one out of reach");
		store.setItem("shell:asideWidth", "mine");
		assert.equal(store.getItem("shell:asideWidth"), "mine");
		assert.equal(store.items.get("shell:asideWidth"), "real");

		store.clear();
		assert.equal(store.getItem("shell:asideWidth"), null);
		assert.deepEqual(entries(store).toSorted((left, right) => left.localeCompare(right)), ["instance:other:shell:asideWidth", "shell:asideWidth"]);
	}
}
