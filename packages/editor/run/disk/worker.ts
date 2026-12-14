import type { Asked } from ".";
import type { Wanted } from "../install";
import { configure, fs } from "@zenfs/core";
import { WebAccess } from "@zenfs/dom";
import { unpack } from "almostnode/packages";
import { ANSWERED, ASKED, CHUNK, DATA, keyOf, LENGTH, STATE, TOTAL } from ".";
import { tarball } from "../../workbench/tarballs";

// What the page tells the reader: a realm's channel to serve, packages to list, a run's tree to fetch ahead of its
// requires, or a file the workbench reads.
export type Told = { "serve": SharedArrayBuffer } | { "id": number; "list": Wanted[] } | { "id": number; "prefetch": Wanted[] } | { "id": number; "read": Wanted & { "path": string } };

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

// The names of the packages a realm has placed, which a run required, kept for every session after: a run's tree is
// fetched ahead of its requires only where an earlier run required it, so a dependency nothing requires, like the
// googleapis util's ESLint config brings in, is never fetched.
const required = (async function() {
	await mounted;

	try {
		return new Set((await fs.promises.readFile(`${AT}/required`, "utf8")).split("\n").filter((name) => name !== ""));
	} catch {
		return new Set<string>();
	}
})();

async function requiredBy(name: string): Promise<void> {
	const names = await required;

	if (!names.has(name)) {
		names.add(name);
		await fs.promises.appendFile(`${AT}/required`, name + "\n");
	}
}

const listings = new Map<string, Promise<string>>();
const places = new Map<string, Map<string, [number, number]>>();

// A package's version as its unzipped tarball, `<name>@<version>.tar`, and where each file is in it,
// `<name>@<version>.files`, written last, so a listing on disk means its tarball is whole there. A version's tarball
// never changes, so what's on disk is kept for every session after.
function listed({ name, version, "tarball": resolved }: Wanted): Promise<string> {
	const key = keyOf(name, version);

	if (!listings.has(key)) {
		listings.set(key, (async function() {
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

			return listing;
		})().catch(function(error: unknown) {
			listings.delete(key);

			throw error;
		}));
	}

	return listings.get(key);
}

async function placeOf(want: Wanted, path: string): Promise<[number, number]> {
	const key = keyOf(want.name, want.version);

	if (!places.has(key)) {
		places.set(key, new Map((await listed(want)).split("\n").filter((line) => line !== "").map(function(line) {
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

// (at most `most` bytes of a file, from `from` on, and how long it is)
async function readSome(want: Wanted, path: string, from = 0, most = Infinity): Promise<{ "total": number; "bytes": Uint8Array }> {
	const [offset, size] = await placeOf(want, path);
	const bytes = new Uint8Array(Math.max(0, Math.min(most, size - from)));
	const handle = await fs.promises.open(`${AT}/${keyOf(want.name, want.version)}.tar`, "r");

	try {
		await handle.read(bytes, 0, bytes.length, offset + from);
	} finally {
		await handle.close();
	}

	return { "total": size, "bytes": bytes };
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

			if (asked.path === undefined) {
				const whole = encoder.encode(await listed(asked));

				if (asked.from === 0) {
					void requiredBy(asked.name);
				}

				answer = {
					"total": whole.length,
					"bytes": whole.subarray(asked.from, asked.from + CHUNK)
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

	if ("serve" in told) {
		void serve(told.serve);

		return;
	}

	void (async function() {
		try {
			if ("list" in told) {
				postMessage({ "id": told.id, "listings": await Promise.all(told.list.map(async (want) => listed(want).catch(() => undefined))) } satisfies Answer);
			} else if ("prefetch" in told) {
				const names = await required;
				const listings = await Promise.all(told.prefetch.map(async (want) => (names.has(want.name)
					? listed(want).catch(() => undefined)
					: undefined)));

				postMessage({ "id": told.id, "listings": listings } satisfies Answer);
			} else {
				const { bytes } = await readSome(told.read, told.read.path);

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
