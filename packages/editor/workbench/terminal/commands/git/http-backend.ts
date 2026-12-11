import type { CommandResult } from "../../catalog";
import { isEntry } from "@brianjenkins94/util/env";
import { fs } from "@zenfs/core";
import { currentBranch, deleteRef, indexPack, listBranches, packObjects, readCommit, readTree, resolveRef, writeRef } from "isomorphic-git";

const ZERO = "0".repeat(40);
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function joined(parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
	let at = 0;

	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}

	return out;
}

const FLUSH = encoder.encode("0000");

function pkt(line: string | Uint8Array): Uint8Array {
	const body = typeof line === "string"
		? encoder.encode(line)
		: line;

	return joined([
		encoder.encode((body.length + 4).toString(16).padStart(4, "0")),
		body
	]);
}

// Each chunk on band 1, as side-band-64k carries it.
function banded(data: Uint8Array): Uint8Array[] {
	const parts: Uint8Array[] = [];

	for (let at = 0; at < data.length; at += 65_515) {
		parts.push(pkt(joined([
			Uint8Array.of(1),
			data.subarray(at, at + 65_515)
		])));
	}

	return parts;
}

// The pkt-lines up to the first that isn't one, flushes skipped, and where the rest starts: a push's pack.
function lines(body: Uint8Array): { "lines": string[]; "rest": Uint8Array } {
	const read: string[] = [];
	let at = 0;

	while (at + 4 <= body.length) {
		const length = Number.parseInt(decoder.decode(body.subarray(at, at + 4)), 16);

		if (Number.isNaN(length)) {
			break;
		}

		if (length === 0) {
			at += 4;
		} else {
			read.push(decoder.decode(body.subarray(at + 4, at + length)).replace(/\n$/u, ""));
			at += length;
		}
	}

	return {
		"lines": read,
		"rest": body.subarray(at)
	};
}

// (bytes as just-bash carries them: a character each)
export function toBytes(text: string): Uint8Array {
	return Uint8Array.from(text, (character) => character.charCodeAt(0));
}

function fromBytes(bytes: Uint8Array): string {
	let text = "";

	for (let at = 0; at < bytes.length; at += 8192) {
		text += String.fromCharCode(...bytes.subarray(at, at + 8192));
	}

	return text;
}

function answered(headers: Record<string, string>, body: Uint8Array): CommandResult {
	return {
		"stdout": fromBytes(joined([
			encoder.encode(Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`).join("") + "\r\n"),
			body
		])),
		"stderr": "",
		"exitCode": 0,
		"stdoutKind": "bytes"
	};
}

// The repository's branches and what each points at, HEAD first where it's asked for.
async function refsOf(gitdir: string, head: boolean): Promise<[string, string][]> {
	const refs: [string, string][] = [];

	for (const branch of (await listBranches({ "fs": fs, "gitdir": gitdir })).sort()) {
		refs.push([await resolveRef({ "fs": fs, "gitdir": gitdir, "ref": `refs/heads/${branch}` }), `refs/heads/${branch}`]);
	}

	if (head && refs.length > 0) {
		refs.unshift([await resolveRef({ "fs": fs, "gitdir": gitdir, "ref": "HEAD" }), "HEAD"]);
	}

	return refs;
}

async function advertised(gitdir: string, service: string): Promise<CommandResult> {
	const upload = service === "git-upload-pack";
	const branch = await currentBranch({ "fs": fs, "gitdir": gitdir, "fullname": true });
	const capabilities = upload
		? `side-band-64k shallow${typeof branch !== "string"
			? ""
			: ` symref=HEAD:${branch}`}`
		: "report-status delete-refs side-band-64k no-thin";
	const refs = await refsOf(gitdir, upload);
	const listed = refs.length === 0
		? [`${ZERO} capabilities^{}\0${capabilities}\n`]
		: refs.map(([oid, ref], at) => `${oid} ${ref}${at === 0
				? `\0${capabilities}`
				: ""}\n`);

	return answered({
		"Content-Type": `application/x-${service}-advertisement`,
		"Cache-Control": "no-cache"
	}, joined([
		pkt(`# service=${service}\n`),
		FLUSH,
		...listed.map(pkt),
		FLUSH
	]));
}

// The objects reachable from the given commits, but for those in stop: a branch's history, its trees and its files.
async function reachable(gitdir: string, commits: string[], stop = new Set<string>()): Promise<Set<string>> {
	const seen = new Set<string>();
	const queue: [string, string][] = commits.map((oid) => [oid, "commit"]);

	while (queue.length > 0) {
		const [oid, type] = queue.pop();

		if (!seen.has(oid) && !stop.has(oid)) {
			seen.add(oid);

			if (type === "commit") {
				const { commit } = await readCommit({ "fs": fs, "gitdir": gitdir, "oid": oid });

				queue.push([commit.tree, "tree"], ...commit.parent.map((parent): [string, string] => [parent, "commit"]));
			} else if (type === "tree") {
				const { tree } = await readTree({ "fs": fs, "gitdir": gitdir, "oid": oid });

				queue.push(...tree.filter((entry) => entry.type !== "commit").map((entry): [string, string] => [entry.oid, entry.type]));
			}
		}
	}

	return seen;
}

async function has(gitdir: string, oid: string): Promise<boolean> {
	return readCommit({ "fs": fs, "gitdir": gitdir, "oid": oid }).then(() => true, () => false);
}

// What the client wants, less what it has, as one pack.
async function uploadPack(gitdir: string, body: Uint8Array): Promise<CommandResult> {
	const asked = lines(body).lines;

	if (asked.some((line) => line.startsWith("deepen") || line.startsWith("shallow"))) {
		throw new Error("Not yet implemented.");
	}

	const wants = asked.filter((line) => line.startsWith("want ")).map((line) => line.slice(5, 45));
	const haves: string[] = [];

	for (const oid of asked.filter((line) => line.startsWith("have ")).map((line) => line.slice(5, 45))) {
		if (await has(gitdir, oid)) {
			haves.push(oid);
		}
	}

	const { packfile } = await packObjects({
		"fs": fs,
		"gitdir": gitdir,
		"oids": [
			...await reachable(gitdir, wants, await reachable(gitdir, haves))
		]
	});

	return answered({
		"Content-Type": "application/x-git-upload-pack-result",
		"Cache-Control": "no-cache"
	}, joined([
		pkt("NAK\n"),
		...banded(packfile),
		FLUSH
	]));
}

// The pack the client sends, kept and indexed, and each ref it updates moved, said as report-status says it.
async function receivePack(gitdir: string, body: Uint8Array): Promise<CommandResult> {
	const { "lines": commands, rest } = lines(body);
	const said = ["unpack ok\n"];

	if (rest.length > 0) {
		const name = [
			...rest.subarray(-20)
		].map((byte) => byte.toString(16).padStart(2, "0")).join("");
		const filepath = `objects/pack/pack-${name}.pack`;

		await fs.promises.mkdir(`${gitdir}/objects/pack`, { "recursive": true });
		await fs.promises.writeFile(`${gitdir}/${filepath}`, rest);
		await indexPack({
			"fs": fs,
			"dir": gitdir,
			"gitdir": gitdir,
			"filepath": filepath
		});
	}

	for (const command of commands) {
		const [old, oid, ref] = command.split("\0")[0].split(" ");
		const current = await resolveRef({ "fs": fs, "gitdir": gitdir, "ref": ref }).catch(() => ZERO);

		if (current !== old) {
			said.push(`ng ${ref} stale info\n`);
		} else if (oid === ZERO) {
			await deleteRef({ "fs": fs, "gitdir": gitdir, "ref": ref });
			said.push(`ok ${ref}\n`);
		} else {
			await writeRef({
				"fs": fs,
				"gitdir": gitdir,
				"ref": ref,
				"value": oid,
				"force": true
			});
			said.push(`ok ${ref}\n`);
		}
	}

	return answered({
		"Content-Type": "application/x-git-receive-pack-result",
		"Cache-Control": "no-cache"
	}, joined([
		...banded(joined([
			...said.map(pkt),
			FLUSH
		])),
		FLUSH
	]));
}

// git http-backend, as git-push.ts's test answers a push with it: one request's environment and body in, its CGI answer
// out, over a repository under GIT_PROJECT_ROOT. Its client in the editor is isomorphic-git, so it speaks what that asks
// for: side-band-64k, report-status and no-thin, one round, no deltas.
export async function httpBackend(env: Record<string, string>, stdin: Uint8Array): Promise<CommandResult> {
	const path = env["PATH_INFO"] ?? "";
	const service = new URLSearchParams(env["QUERY_STRING"] ?? "").get("service") ?? "";
	const route = /^(?<repository>.*?)\/(?<what>info\/refs|git-upload-pack|git-receive-pack)$/u.exec(path);

	const { repository, what } = route?.groups ?? {};

	if (route === null || (what === "info/refs" && !["git-upload-pack", "git-receive-pack"].includes(service))) {
		return answered({ "Status": "404 Not Found", "Content-Type": "text/plain" }, encoder.encode("Not Found\n"));
	}

	const gitdir = (env["GIT_PROJECT_ROOT"] ?? "") + repository;

	switch (what) {
		case "info/refs":
			return advertised(gitdir, service);
		case "git-upload-pack":
			return uploadPack(gitdir, stdin);
		default:
			return receivePack(gitdir, stdin);
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const git = await import("isomorphic-git");
	const { remoteHttp } = await import("../../../../shared/git-remote");

	const REMOTE = "http://localhost/someone/repo.git";
	const author = { "name": "test", "email": "test@localhost" };
	const http = remoteHttp(async function({ url, method, body }) {
		const { pathname, search } = new URL(url);
		const { stdout } = await httpBackend({
			"GIT_PROJECT_ROOT": "/remote",
			"PATH_INFO": pathname.replace(/^\/someone/u, ""),
			"QUERY_STRING": search.slice(1),
			"REQUEST_METHOD": method
		}, body ?? new Uint8Array());
		const split = stdout.indexOf("\r\n\r\n");
		const headers = Object.fromEntries(stdout.slice(0, split).split("\r\n").map((line) => line.split(/:\s*/u) as [string, string]));

		return {
			"status": Number((headers["Status"] ?? "200").split(" ")[0]),
			"statusText": "",
			"headers": Object.fromEntries(Object.entries(headers).map(([name, value]) => [
				name.toLowerCase(),
				value
			])),
			"body": toBytes(stdout.slice(split + 4))
		};
	});
	const committed = async (dir: string, file: string, text: string) => {
		await fs.promises.writeFile(`${dir}/${file}`, text);
		await git.add({ "fs": fs, "dir": dir, "filepath": file });

		return git.commit({
			"fs": fs,
			"dir": dir,
			"message": file,
			"author": author
		});
	};

	await git.init({
		"fs": fs,
		"gitdir": "/remote/repo.git",
		"bare": true,
		"defaultBranch": "main"
	});
	await git.init({ "fs": fs, "dir": "/local", "defaultBranch": "main" });

	// A push to an empty repository makes its branch, and a clone of it has what was pushed.
	const first = await committed("/local", "a.txt", "one\n");

	assert.equal((await git.push({
		"fs": fs,
		"http": http,
		"dir": "/local",
		"url": REMOTE,
		"ref": "main"
	})).ok, true);
	assert.equal(await git.resolveRef({ "fs": fs, "gitdir": "/remote/repo.git", "ref": "main" }), first);
	await git.clone({
		"fs": fs,
		"http": http,
		"dir": "/copy",
		"url": REMOTE
	});
	assert.equal(await fs.promises.readFile("/copy/a.txt", "utf8"), "one\n");

	// A push on top of it moves the branch, and a fetch brings only what the clone doesn't have.
	const second = await committed("/local", "b.txt", "two\n");

	assert.equal((await git.push({
		"fs": fs,
		"http": http,
		"dir": "/local",
		"url": REMOTE,
		"ref": "main"
	})).ok, true);
	assert.equal((await git.fetch({
		"fs": fs,
		"http": http,
		"dir": "/copy",
		"url": REMOTE,
		"ref": "main",
		"singleBranch": true
	})).fetchHead, second);
	assert.equal((await git.readBlob({
		"fs": fs,
		"dir": "/copy",
		"oid": second,
		"filepath": "b.txt"
	})).blob.length, 4);
}
