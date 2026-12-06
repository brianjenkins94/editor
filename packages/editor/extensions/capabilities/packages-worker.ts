import { packageCaps } from "@brianjenkins94/util/silo/detect";
import { unpack } from "almostnode/packages";
import { tarballUrl } from "../../workbench/tarballs";

const READ = /(?:\.[cm]?js|^package\.json)$/u;

// What a package's own code can do (F-62): its tarball, fetched and read here, off the extension's thread. Each slice
// asked for is answered as the whole package (no slices: F-62's question), which util takes where none could be built.
globalThis.addEventListener("message", function(event: MessageEvent) {
	const { id, name, version, tarball } = event.data as { "id": number; "name": string; "version": string; "tarball"?: string };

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

			globalThis.postMessage({
				"id": id,
				"caps": packageCaps(files),
				"slices": {}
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
