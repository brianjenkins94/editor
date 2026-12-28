import type { Asked, Ready } from ".";
import type { Wanted } from "../install";
import { configure, fs } from "@zenfs/core";
import { WebAccess } from "@zenfs/dom";
import { unpack } from "almostnode/packages";
import { ANSWERED, ASKED, CHUNK, DATA, keyOf, LENGTH, STATE, TOTAL } from ".";
import { Store } from "../store";
import { tarball } from "../tarballs";
import { importedBy } from "./declarations";

// What the page tells the reader: the store its runs share, a realm's channel to serve, packages to list, a run's tree to fetch ahead of its
// requires, or a file the workbench reads.
export type Told = { "store": SharedArrayBuffer } | { "serve": SharedArrayBuffer } | { "id": number; "list": Wanted[] } | { "id": number; "prefetch": Wanted[] } | { "id": number; "read": Wanted & { "path": string } };

export type Answer = { "id": number; "listings": (string | undefined)[] } | { "id": number; "bytes": Uint8Array } | { "id": number; "error": string };

const AT = "/packages";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// (OPFS, with ZenFS's cache off: its synchronous calls would keep a copy of every file in memory, and none are made)
const mounted = (async function() {
	const root = await navigator.storage.getDirectory();

	await configure({
		"mounts": {
			[AT]: {
				"backend": WebAccess,
				"handle": await root.getDirectoryHandle("packages", { "create": true }),
				"cache": false
			}
		}
	} as Parameters<typeof configure>[0]);
})();

// The names of the packages whose code a realm has read, kept for every session after. Only theirs is fetched whole:
// ahead of a run's requires, where an earlier run read it, and as it's listed. Another is listed from jsDelivr and its
// files fetched one at a time while they're what TypeScript reads, its package.json and declarations, as a lint's
// typed rules look into every package the workspace declares: wrangler's 9 MB or sql.js' 30 MB aren't fetched for that.
const ran = (async function() {
	await mounted;

	try {
		return new Set((await fs.promises.readFile(`${AT}/ran`, "utf8")).split("\n").filter((name) => name !== ""));
	} catch {
		return new Set<string>();
	}
})();

async function runs(name: string): Promise<void> {
	const names = await ran;

	if (!names.has(name)) {
		names.add(name);
		await fs.promises.appendFile(`${AT}/ran`, name + "\n");
	}
}

// (what TypeScript reads of a package: none of it runs)
const declares = (path: string): boolean => /(?:^|\/)package\.json$|\.d\.[cm]?ts$/u.test(path);

// (a tarball from somewhere other than npm isn't on jsDelivr)
const fromNpm = (want: Wanted): boolean => want.tarball === undefined || want.tarball.startsWith("https://registry.npmjs.org/");

const listings = new Map<string, Promise<string>>();
const wholes = new Map<string, Promise<string>>();
const places = new Map<string, Map<string, [number, number]>>();

function once(promises: Map<string, Promise<string>>, key: string, make: () => Promise<string>): Promise<string> {
	if (!promises.has(key)) {
		promises.set(key, make().catch(function(error: unknown) {
			promises.delete(key);

			throw error;
		}));
	}

	return promises.get(key);
}

// A package's version as its unzipped tarball, `<name>@<version>.tar`, and where each file is in it,
// `<name>@<version>.files`, written last, so a listing on disk means its tarball is whole there. A version's tarball
// never changes, so what's on disk is kept for every session after.
function whole({ name, version, "tarball": resolved }: Wanted): Promise<string> {
	const key = keyOf(name, version);

	return once(wholes, key, async function() {
		await mounted;

		try {
			return await fs.promises.readFile(`${AT}/${key}.files`, "utf8");
		} catch {
			// (not unpacked yet)
		}

		const files = unpack(await tarball(name, version, resolved));
		const first = files.values().next().value as Uint8Array | undefined;
		const listing = [...files].map(([path, bytes]) => `${path}\t${bytes.byteOffset}\t${bytes.length}`).join("\n");

		await fs.promises.writeFile(`${AT}/${key}.tar`, first === undefined
			? new Uint8Array()
			: new Uint8Array(first.buffer));
		await fs.promises.writeFile(`${AT}/${key}.files`, listing);
		places.delete(key);

		return listing;
	});
}

// A package's files and their sizes, `path\toffset\tsize` lines: whole, where it's on disk or its code has run, else
// jsDelivr's list of them, `<name>@<version>.list`, with no offset (-1), as none is in a tarball here.
function listed(want: Wanted): Promise<string> {
	const key = keyOf(want.name, want.version);

	return once(listings, key, async function() {
		await mounted;

		if ((await ran).has(want.name) || !fromNpm(want)) {
			return whole(want);
		}

		for (const file of [`${key}.files`, `${key}.list`]) {
			try {
				return await fs.promises.readFile(`${AT}/${file}`, "utf8");
			} catch {
				// (not here)
			}
		}

		try {
			const response = await fetch(`https://data.jsdelivr.com/v1/packages/npm/${want.name}@${want.version}?structure=flat`);

			if (!response.ok) {
				throw new Error(`jsDelivr: ${response.status} for ${want.name}@${want.version}.`);
			}

			const { files } = await response.json() as { "files": { "name": string; "size": number }[] };
			const listing = files.map((file) => `${file.name.slice(1)}\t-1\t${file.size}`).join("\n");

			await fs.promises.writeFile(`${AT}/${key}.list`, listing);

			return listing;
		} catch {
			return whole(want);
		}
	});
}

async function placeOf(want: Wanted, path: string): Promise<[number, number]> {
	const key = keyOf(want.name, want.version);

	if (!places.has(key)) {
		let listing: string;

		try {
			listing = await fs.promises.readFile(`${AT}/${key}.files`, "utf8");
		} catch {
			listing = await listed(want);
		}

		places.set(key, new Map(listing.split("\n").filter((line) => line !== "").map(function(line) {
			const fields = line.split("\t");

			return [
				fields.slice(0, -2).join("\t"),
				[
					Number(fields.at(-2)),
					Number(fields.at(-1))
				]
			];
		})));
	}

	const place = places.get(key).get(path);

	if (place === undefined) {
		throw new Error(`${want.name}@${want.version} has no ${path}.`);
	}

	return place;
}

const arriving = new Map<string, Promise<Uint8Array>>();

// A file of a package that isn't whole here, what TypeScript reads, fetched alone and kept beside it. The files of the
// package it imports are fetched as it arrives: TypeScript asks for them next, one at a time, and 3,000 of them took
// 80 s.
function declaration(want: Wanted, path: string, size: number): Promise<Uint8Array> {
	const at = `${AT}/${keyOf(want.name, want.version)}/${path}`;

	if (!arriving.has(at)) {
		arriving.set(at, fs.promises.readFile(at).then((bytes) => new Uint8Array(bytes), async () => fetched(want, path, size, at)).finally(() => arriving.delete(at)));
	}

	return arriving.get(at);
}

async function fetched(want: Wanted, path: string, size: number, at: string): Promise<Uint8Array> {
	const response = await fetch(`https://cdn.jsdelivr.net/npm/${want.name}@${want.version}/${encodeURI(path)}`);
	const bytes = new Uint8Array(await response.arrayBuffer());

	if (!response.ok || bytes.length !== size) {
		throw new Error(`jsDelivr: ${response.status} for ${want.name}@${want.version}/${path}.`);
	}

	for (const imported of importedBy(path, decoder.decode(bytes), (each) => places.get(keyOf(want.name, want.version))?.has(each) === true)) {
		// (what fails here is asked for again as TypeScript reaches it)
		void placeOf(want, imported).then(async ([, length]) => declaration(want, imported, length)).catch(() => undefined);
	}

	await fs.promises.mkdir(at.slice(0, at.lastIndexOf("/")), { "recursive": true });
	await fs.promises.writeFile(at, bytes);

	return bytes;
}

// (what was last read of a few tarballs, each from the file asked for on: a bundler reads a package's files one after
// another, as lucide's 1,900 icons are, and opening its tarball for each cost more than the reading)
const AHEAD = 1024 * 1024;
const AHEAD_OF = 8;
const ahead = new Map<string, { "at": number; "bytes": Uint8Array }>();

async function bytesAt(key: string, at: number, length: number): Promise<Uint8Array> {
	const kept = ahead.get(key);

	if (kept !== undefined && at >= kept.at && at + length <= kept.at + kept.bytes.length) {
		return kept.bytes.slice(at - kept.at, at - kept.at + length);
	}

	const bytes = new Uint8Array(Math.max(length, AHEAD));
	const handle = await fs.promises.open(`${AT}/${key}.tar`, "r");

	try {
		const { bytesRead } = await handle.read(bytes, 0, bytes.length, at);

		if (length <= AHEAD) {
			ahead.delete(key);
			ahead.set(key, { "at": at, "bytes": bytes.subarray(0, bytesRead) });
		}
	} finally {
		await handle.close();
	}

	if (ahead.size > AHEAD_OF) {
		ahead.delete(ahead.keys().next().value);
	}

	return bytes.slice(0, length);
}

// (at most `most` bytes of a file, from `from` on, and how long it is: a file that runs makes its package whole first)
async function readSome(want: Wanted, path: string, from = 0, most = Infinity): Promise<{ "total": number; "bytes": Uint8Array }> {
	let [offset, size] = await placeOf(want, path);

	if (offset < 0 && declares(path)) {
		return {
			"total": size,
			"bytes": (await declaration(want, path, size)).subarray(from, from + Math.min(most, size))
		};
	}

	if (offset < 0) {
		void runs(want.name);
		await whole(want);
		[offset, size] = await placeOf(want, path);
	}

	const bytes = await bytesAt(keyOf(want.name, want.version), offset + from, Math.max(0, Math.min(most, size - from)));

	if (!declares(path)) {
		void runs(want.name);
	}

	return { "total": size, "bytes": bytes };
}

const KEEPS_AFTER_MS = 1000;

// (the store runs share now, and what of the disk's it has been given)
let shared: { "store": Store; "given": Map<string, Promise<void>> } | undefined;
const keeping = new Map<string, Set<string>>();
let keepsAt: ReturnType<typeof setTimeout> | undefined;

// A package's code made ready to run, put in the store from disk: all that any run made of it, as the first to miss any
// asks, so a run after a reload makes none of it again.
async function give(of: string, store: Store): Promise<void> {
	await mounted;

	for (const file of await fs.promises.readdir(`${AT}/${of}`).catch(() => [])) {
		for (const [key, code] of JSON.parse(await fs.promises.readFile(`${AT}/${of}/${file}`, "utf8")) as [string, string][]) {
			store.putText(key, code);
		}
	}
}

// (a file of its own for each time, as another tab's reader may be keeping some too)
async function keep(): Promise<void> {
	const all = [...keeping];
	const { store } = shared;

	keeping.clear();
	await mounted;

	for (const [of, keys] of all) {
		const code = [...keys].map((key) => [key, store.getText(key)]).filter(([, text]) => text !== undefined);

		if (code.length === 0) {
			continue;
		}

		await fs.promises.mkdir(`${AT}/${of}`, { "recursive": true });
		await fs.promises.writeFile(`${AT}/${of}/${crypto.randomUUID()}`, JSON.stringify(code));
	}
}

async function ready({ of, "keep": key }: Ready): Promise<void> {
	if (shared === undefined) {
		return;
	}

	if (key === undefined) {
		if (!shared.given.has(of)) {
			shared.given.set(of, give(of, shared.store));
		}

		// (what can't be read is made again)
		await shared.given.get(of).catch(() => undefined);

		return;
	}

	if (!keeping.has(of)) {
		keeping.set(of, new Set());
	}

	keeping.get(of).add(key);
	clearTimeout(keepsAt);
	// (a disk with no room keeps none of it)
	keepsAt = setTimeout(() => { void keep().catch(() => undefined); }, KEEPS_AFTER_MS);
}

// A realm's channel, answered as it asks, one ask at a time.
async function serve(channel: SharedArrayBuffer): Promise<void> {
	const words = new Int32Array(channel);
	const bytes = new Uint8Array(channel);

	for (;;) {
		const state = Atomics.load(words, STATE);

		if (state !== ASKED) {
			const waited = Atomics.waitAsync(words, STATE, state);

			if (waited.async) {
				await waited.value;
			}

			continue;
		}

		const asked = JSON.parse(decoder.decode(bytes.slice(DATA, DATA + words[LENGTH]))) as Asked;

		try {
			let answer: { "total": number; "bytes": Uint8Array };

			if ("of" in asked) {
				await ready(asked);
				answer = { "total": 0, "bytes": new Uint8Array() };
			} else if (asked.path === undefined) {
				const listing = encoder.encode(await listed(asked));

				answer = {
					"total": listing.length,
					"bytes": listing.subarray(asked.from, asked.from + CHUNK)
				};
			} else {
				answer = await readSome(asked, asked.path, asked.from, CHUNK);
			}

			bytes.set(answer.bytes, DATA);
			words[LENGTH] = answer.bytes.length;
			words[TOTAL] = answer.total;
		} catch (error) {
			const said = encoder.encode(String((error as Error)?.message ?? error)).subarray(0, CHUNK);

			bytes.set(said, DATA);
			words[LENGTH] = said.length;
			words[TOTAL] = -1;
		}

		Atomics.store(words, STATE, ANSWERED);
		Atomics.notify(words, STATE);
	}
}

addEventListener("message", function(event: MessageEvent) {
	const told = event.data as Told;

	if ("store" in told) {
		shared = { "store": new Store(told.store), "given": new Map() };

		return;
	}

	if ("serve" in told) {
		void serve(told.serve);

		return;
	}

	void (async function() {
		try {
			if ("list" in told) {
				postMessage({ "id": told.id, "listings": await Promise.all(told.list.map(async (want) => listed(want).catch(() => undefined))) } satisfies Answer);
			} else if ("prefetch" in told) {
				const names = await ran;
				const listings = await Promise.all(told.prefetch.map(async (want) => (names.has(want.name)
					? whole(want).catch(() => undefined)
					: undefined)));

				postMessage({ "id": told.id, "listings": listings } satisfies Answer);
			} else {
				// (a copy, as it's given away and another may be waiting for the same file)
				const bytes = (await readSome(told.read, told.read.path)).bytes.slice();

				postMessage({ "id": told.id, "bytes": bytes } satisfies Answer, [bytes.buffer]);
			}
		} catch (error) {
			postMessage({
				"id": told.id,
				"error": String((error as Error)?.message ?? error)
			} satisfies Answer);
		}
	})();
});
