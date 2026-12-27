// eslint-disable-next-line node/prefer-global/buffer -- the browser has NO global Buffer; this import IS the polyfill we assign to globalThis below (isomorphic-git needs it)
import { Buffer } from "node:buffer";
import { fs, InMemory } from "@zenfs/core";
import { clone, currentBranch } from "isomorphic-git";
import { remoteHttp } from "../shared/git-remote";
import { remote } from "./git-push";

// eslint-disable-next-line ts/naming-convention -- the `Buffer` global isomorphic-git reads
(globalThis as unknown as { "Buffer"?: unknown }).Buffer ??= Buffer;

const MOUNT = "/clone";

export interface ClonedRepo {
	"branch": string;
	"files": { "path": string; "bytes": Uint8Array }[];
}

export async function cloneRepo(owner: string, repo: string): Promise<ClonedRepo> {
	const dir = MOUNT + "/" + owner + "-" + repo;

	fs.mount(MOUNT, InMemory.create({ "label": "clone" }));

	try {
		await clone({
			"fs": fs,
			"dir": dir,
			"http": remoteHttp(remote),
			"url": `https://github.com/${owner}/${repo}.git`,
			"singleBranch": true,
			"depth": 1
		});

		const files: ClonedRepo["files"] = [];
		const walk = async (at: string, rel: string): Promise<void> => {
			for (const name of await fs.promises.readdir(at)) {
				const full = at + "/" + name;
				const path = rel === "" ? name : rel + "/" + name;

				if ((await fs.promises.stat(full)).isDirectory()) {
					await walk(full, path);
				} else {
					files.push({ "path": path, "bytes": new Uint8Array(await fs.promises.readFile(full)) });
				}
			}
		};

		await walk(dir, "");

		return { "branch": (await currentBranch({ "fs": fs, "dir": dir })) || "main", "files": files };
	} finally {
		await fs.umount(MOUNT);
	}
}
