import type { fs } from "@zenfs/core";
// eslint-disable-next-line node/prefer-global/buffer -- a browser has no global Buffer, and isomorphic-git reads one: this is it
import { Buffer } from "node:buffer";
import { isEntry } from "@brianjenkins94/util/env";
import { clone } from "isomorphic-git";
import http from "isomorphic-git/http/web";

globalThis.Buffer = Buffer;

export async function loadRepository(workspace: typeof fs, name: string): Promise<void> {
	await clone({
		"fs": workspace,
		"http": http,
		"dir": "/workspace",
		"url": "https://github.com/" + name + ".git",
		"corsProxy": "https://cors.isomorphic-git.org",
		"singleBranch": true,
		"depth": 1
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { mountWorkspace } = await import("./workspace");

	const workspace = await mountWorkspace(new SharedArrayBuffer(16 * 1024 * 1024));

	await loadRepository(workspace, "octocat/Hello-World");

	assert.equal(workspace.readFileSync("/workspace/README", "utf8"), "Hello World!\n");
}
