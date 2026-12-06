import { isEntry } from "@brianjenkins94/util/env";

const PREFIX = "instance:";

export const instanced = (instance: string, name: string): string => `${PREFIX}${instance}:${name}`;

export function ownName(instance: string, name: string): string | undefined {
	return name.startsWith(instanced(instance, ""))
		? name.slice(instanced(instance, "").length)
		: undefined;
}

export const anyInstance = (name: string): boolean => name.startsWith(PREFIX);

function named(): string | undefined {
	if (typeof window === "undefined") {
		return undefined;
	}

	try {
		for (let frame: Window = window; ; frame = frame.parent) {
			const name = new URLSearchParams(frame.location.search).get("instance") ?? signingInto(frame);

			if (name !== null && name !== "" && name !== undefined) {
				return name;
			}

			if (frame.parent === frame) {
				return undefined;
			}
		}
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
	return window.parent === window || new URLSearchParams(location.search).get("instance") !== null || landing !== undefined;
}

export function ownKeys(): string[] {
	const keys = Object.keys(localStorage);

	return instance === undefined
		? keys
		: keys.flatMap((key) => ownName(instance, key) ?? []);
}

export function seedFiles(search: string): Record<string, string> | undefined {
	const seed = new URLSearchParams(search).get("seed");

	if (instance === undefined || seed === null) {
		return undefined;
	}

	return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(seed), (character) => character.codePointAt(0)))) as Record<string, string>;
}

export function isolate(name: string, factory: Pick<IDBFactory, "open" | "deleteDatabase" | "databases">, storage: Pick<Storage, "getItem" | "setItem" | "removeItem" | "clear">, entries: (store: Storage) => string[]): void {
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

export function isolateDatabaseNames(name: string, database: { "prototype": IDBDatabase }): void {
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
