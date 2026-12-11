import type { Slice } from "./baseline";
import type { Rolldown } from "./slice";
import { packageCaps } from "@brianjenkins94/util/silo/detect";
import { unpack } from "almostnode/packages";
import { tarballUrl } from "../../workbench/tarballs";
import { sliceCaps } from "./slice";

const READ = /(?:\.[cm]?js|^package\.json)$/u;

// (rolldown's browser build, beside this worker, D-44: loaded from where the extension says the first time a slice is
// asked for, through the extension host's `importExt`, which finds what an extension's file is served at. It starts
// workers of its own, which a browser that can't start a worker from a worker never loads, as the desktop app's pane
// can't, so it's given up on after a while, and every slice is the whole package's)
const LOAD_MS = 30_000;

let bundler: Promise<Rolldown> | undefined;

function rolldown(url: string): Promise<Rolldown> {
	const importing = (globalThis as { "importExt"?: (url: string) => Promise<unknown> }).importExt ?? (async (url: string) => import(/* @vite-ignore */ url));

	bundler ??= Promise.race([
		importing(url).then((loaded: { "rolldown": Rolldown }) => loaded.rolldown),
		new Promise<never>(function(_resolve, reject) {
			setTimeout(function() {
				reject(new Error("Unable to load the bundler."));
			}, LOAD_MS);
		})
	]);

	return bundler;
}

// What a package's own code can do (F-62): its tarball, fetched and read here, off the extension's thread, and what each
// slice asked for reaches, the members of it the code imports (D-40). A slice that can't be built is null, and the whole
// package's capabilities stand for it.
globalThis.addEventListener("message", function(event: MessageEvent) {
	const { id, name, version, tarball, slices = [], "bundler": at } = event.data as { "id": number; "name": string; "version": string; "tarball"?: string; "slices"?: Slice[]; "bundler"?: string };

	void (async function() {
		try {
			const url = tarballUrl(name, version, tarball);
			const response = await fetch(url);

			if (!response.ok) {
				throw new Error(`${String(response.status)} from ${url}`);
			}

			const decoder = new TextDecoder();
			const files = new Map([
				...unpack(new Uint8Array(await response.arrayBuffer()))
			].filter(([path]) => READ.test(path)).map(([path, bytes]) => [
				path,
				decoder.decode(bytes)
			] as const));
			const sliced: Record<string, string[] | null> = {};

			for (const slice of slices) {
				sliced[slice.key] = await rolldown(at).then(async (bundle) => sliceCaps(bundle, name, files, slice.spec, slice.members)).catch(() => undefined) ?? null;
			}

			globalThis.postMessage({
				"id": id,
				"caps": packageCaps(files),
				"slices": sliced
			});
		} catch (error) {
			globalThis.postMessage({
				"id": id,
				"error": error instanceof Error
					? error.message
					: String(error)
			});
		}
	})();
});

globalThis.postMessage({ "ready": true });
