import { isEntry } from "@brianjenkins94/util/env";

// A text's git blob id, as `git hash-object` names it: what a run's versions, a parse and a commit's files join on.
export async function blobOid(text: string): Promise<string> {
	const body = new TextEncoder().encode(text);
	const header = new TextEncoder().encode(`blob ${body.length}\0`);
	const bytes = new Uint8Array(header.length + body.length);

	bytes.set(header);
	bytes.set(body, header.length);

	return [
		...new Uint8Array(await crypto.subtle.digest("SHA-1", bytes))
	].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	assert.equal(await blobOid("hello\n"), "ce013625030ba8dba906f756967f9e9ca394464a");

	// (its length is in bytes, not characters, as git counts it)
	const { hashBlob } = await import("isomorphic-git");

	assert.equal(await blobOid("naïve\n"), (await hashBlob({
		"object": new TextEncoder().encode("naïve\n")
	})).oid);
}
