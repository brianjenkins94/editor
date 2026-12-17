// eslint-disable-next-line node/prefer-global/buffer -- the browser has NO global Buffer; this import IS the polyfill we assign to globalThis below (isomorphic-git needs it)
import { Buffer } from "node:buffer";
import { fs, InMemory } from "@zenfs/core";
import { clone, currentBranch } from "isomorphic-git";
import http from "isomorphic-git/http/web";
import { answerOf, remoteHttp } from "../shared/git-remote";
import { API, dpopFetch } from "./session";

// eslint-disable-next-line ts/naming-convention -- the `Buffer` global isomorphic-git reads
(globalThis as unknown as { "Buffer"?: unknown }).Buffer ??= Buffer;

const CORS_PROXY = "https://cors.isomorphic-git.org";

const MOUNT = "/clone";

export interface ClonedRepo {
	"branch": string;
	"files": { "path": string; "bytes": Uint8Array }[];
}

const signedInHttp = remoteHttp(async function({ url, method, headers, body }) {
	return answerOf(await dpopFetch(url, {
		"method": method,
		"headers": headers,
		...body === undefined
			? {}
			: {
					"body": new Uint8Array(body)
				}
	}));
});

export async function cloneRepo(owner: string, repo: string, signedIn: boolean): Promise<ClonedRepo> {
	const dir = MOUNT + "/" + owner + "-" + repo;

	fs.mount(MOUNT, InMemory.create({ "label": "clone" }));

	try {
		await clone({
			"fs": fs,
			"dir": dir,
			...signedIn
				? { "http": signedInHttp, "url": `${API}/github/git/${owner}/${repo}.git` }
				: { "http": http, "url": "https://github.com/" + owner + "/" + repo + ".git", "corsProxy": CORS_PROXY },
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
