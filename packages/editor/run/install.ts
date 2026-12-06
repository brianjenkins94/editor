import type { Resolved, VersionsFile } from "../workbench/versions";
import { fs } from "@zenfs/core";
import { unpack } from "almostnode/packages";
import { tarballUrl } from "../workbench/tarballs";

// Where a run's packages from npm go: its own memory, not the workspace (D-7). almostnode looks here last.
const MEMORY = "/node_modules";

export function pinsOf(root: string): Record<string, Resolved> {
	for (const at of [`${root}/.silo/versions.json`, `${root}/.silo/local/versions.json`]) {
		try {
			return (JSON.parse(fs.readFileSync(at, "utf8")) as VersionsFile).packages;
		} catch {
			// (not kept there)
		}
	}

	return {};
}

// (almostnode asks synchronously, and a worker may wait on a request)
function fetchSync(url: string): Uint8Array {
	const request = new XMLHttpRequest();

	request.open("GET", url, false);
	request.responseType = "arraybuffer";
	request.send();

	if (request.status !== 200) {
		throw new Error(`${url} answered ${request.status}.`);
	}

	return new Uint8Array(request.response as ArrayBuffer);
}

function unpackAt(dir: string, name: string, version: string, tarball?: string): void {
	for (const [path, bytes] of unpack(fetchSync(tarballUrl(name, version, tarball)))) {
		const file = `${dir}/${path}`;

		fs.mkdirSync(file.slice(0, file.lastIndexOf("/")), { "recursive": true });
		fs.writeFileSync(file, bytes);
	}
}

// A package a run requires that nothing in node_modules has, fetched at the version .silo/versions.json pins, with the
// versions of its own that it pins nested under it.
export function installer(root: string): (name: string) => boolean {
	const packages = pinsOf(root);

	return function(name) {
		const pinned = packages[name];

		if (pinned === undefined || pinned.link !== undefined) {
			return false;
		}

		unpackAt(`${MEMORY}/${name}`, pinned.alias ?? name, pinned.version, pinned.tarball);

		for (const [inner, version] of Object.entries(pinned.nested ?? {})) {
			unpackAt(`${MEMORY}/${name}/node_modules/${inner}`, inner, version);
		}

		return true;
	};
}
