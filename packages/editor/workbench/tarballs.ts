import type { Resolved } from "./versions";
import { isEntry } from "@brianjenkins94/util/env";
import { logger } from "@brianjenkins94/util/logger";

const log = logger({ "source": "workbench" });

// (each tarball being fetched, so those asking for it at once share one fetch: it's kept on disk, unpacked, not here)
const fetching = new Map<string, Promise<Uint8Array>>();

export const tarballUrl = (name: string, version: string, resolved?: string): string => resolved ?? `https://registry.npmjs.org/${name}/-/${name.slice(name.lastIndexOf("/") + 1)}-${version}.tgz`;

// (one from npm is fetched when a run first requires it: what's linked, or published elsewhere, is put in node_modules)
export const installsLocally = (each: Resolved): boolean => each.link !== undefined || (each.tarball !== undefined && !each.tarball.startsWith("https://registry.npmjs.org/"));

// What's installed with a package, as npm installs it: its dependencies, optional ones and the peers it doesn't mark
// optional. (util's are all optional, so its consumers declare the ones they need, and googleapis isn't pinned for all)
export interface Manifest { "version"?: string; "dependencies"?: Record<string, string>; "peerDependencies"?: Record<string, string>; "peerDependenciesMeta"?: Record<string, { "optional"?: boolean }>; "optionalDependencies"?: Record<string, string>; "os"?: unknown; "cpu"?: unknown }

export function installedWith(manifest: Manifest): Record<string, string> {
	return {
		...Object.fromEntries(Object.entries(manifest.peerDependencies ?? {}).filter(([peer]) => manifest.peerDependenciesMeta?.[peer]?.optional !== true)),
		...manifest.optionalDependencies,
		...manifest.dependencies
	};
}

export function tarball(name: string, version: string, resolved?: string): Promise<Uint8Array> {
	const url = tarballUrl(name, version, resolved);

	if (!fetching.has(url)) {
		fetching.set(url, log.span("editor.workbench.tarballs.fetch", { "name": name, "version": version }, async (span) => {
			const response = await fetch(url);

			if (!response.ok) {
				throw new Error(`${name}@${version}: ${response.status} from ${url}`);
			}

			const bytes = new Uint8Array(await response.arrayBuffer());

			span.end({ "bytes": bytes.length });

			return bytes;
		}).finally(() => {
			fetching.delete(url);
		}));
	}

	return fetching.get(url);
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	const fetched: string[] = [];
	let failing = true;

	// (the network: each URL answers its own name, but the Pages tarball fails the first time it's asked)
	globalThis.fetch = async function(url) {
		fetched.push(String(url));

		return Promise.resolve(String(url).includes("brianjenkins94.github.io") && failing
			? new Response("", { "status": 503 })
			: new Response(String(url)));
	};

	const text = async (bytes: Promise<Uint8Array>) => new TextDecoder().decode(await bytes);

	// A tarball is fetched once for all who ask for it at once, from npm unless it's published elsewhere.
	assert.deepEqual(await Promise.all([
		text(tarball("ms", "2.1.3")),
		text(tarball("ms", "2.1.3"))
	]), ["https://registry.npmjs.org/ms/-/ms-2.1.3.tgz", "https://registry.npmjs.org/ms/-/ms-2.1.3.tgz"]);
	assert.equal(await text(tarball("@scope/name", "1.0.0")), "https://registry.npmjs.org/@scope/name/-/name-1.0.0.tgz");
	assert.equal(await text(tarball("ms", "2.1.2")), "https://registry.npmjs.org/ms/-/ms-2.1.2.tgz");
	assert.equal(fetched.length, 3);

	// One that failed is fetched again when next asked for, from where it's published.
	const PAGES = "https://brianjenkins94.github.io/lib/util@latest.tgz";

	await assert.rejects(tarball("@brianjenkins94/util", "0.0.0", PAGES), /503/u);
	failing = false;
	assert.equal(await text(tarball("@brianjenkins94/util", "0.0.0", PAGES)), PAGES);
	assert.deepEqual(fetched.slice(3), [PAGES, PAGES]);
}
