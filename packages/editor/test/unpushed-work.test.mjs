/**
 * A load that replaces the workspace keeps what of its repository isn't pushed (workbench/unpushed-work.ts), and loading
 * that repository again brings it back over the fresh clone, merged with what GitHub changed meanwhile. VS Code's API,
 * stood in for what the load reaches of it; on zen-fs's in-memory filesystem, with isomorphic-git making the clones.
 *
 *   node --import tsx --test test/unpushed-work.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { fs } from "@zenfs/core";
import * as git from "isomorphic-git";

const { openProject } = await import("../workbench/project.ts");
const { keptPath, mergeText, restoredMessage, settle } = await import("../workbench/unpushed-work.ts");

const ROOT = "/workspace";
const encode = (text) => new TextEncoder().encode(text);
const read = (path) => fs.readFileSync(path, "utf8");
const log = {
	"info": () => undefined,
	"warn": () => undefined,
	"error": () => undefined,
	"span": async (_name, _attrs, body) => body({
		"info": () => undefined,
		"warn": () => undefined,
		"end": () => undefined
	})
};
const shown = [];
const vscode = {
	"Uri": {
		"file": (path) => ({ "path": path })
	},
	"TabInputText": class {},
	"window": {
		"tabGroups": {
			"all": [],
			"close": async () => undefined
		},
		"showTextDocument": async () => undefined,
		"showInformationMessage": async (message) => { shown.push(message); }
	},
	"commands": {
		"executeCommand": async () => undefined
	},
	"workspace": {
		"textDocuments": [],
		"openTextDocument": async () => ({}),
		"fs": {
			"readDirectory": async ({ path }) => fs.readdirSync(path).map((name) => [
				name,
				fs.statSync(`${path}/${name}`).isDirectory()
					? 2
					: 1
			]),
			"delete": async ({ path }) => {
				fs.rmSync(path, { "recursive": true });
			},
			"writeFile": async ({ path }, bytes) => {
				fs.writeFileSync(path, bytes);
			}
		}
	}
};
const author = { "name": "test", "email": "test@example.com" };

async function cloneOf(repo, files) {
	const dir = `/clones/${repo}`;

	fs.rmSync(dir, { "recursive": true, "force": true });
	fs.mkdirSync(dir, { "recursive": true });
	await git.init({ "fs": fs, "dir": dir, "defaultBranch": "main" });

	for (const [path, text] of Object.entries(files)) {
		fs.writeFileSync(`${dir}/${path}`, text);
		await git.add({ "fs": fs, "dir": dir, "filepath": path });
	}

	const oid = await git.commit({
		"fs": fs,
		"dir": dir,
		"message": "pushed",
		"author": author
	});

	await git.setConfig({
		"fs": fs,
		"dir": dir,
		"path": "remote.origin.url",
		"value": `https://github.com/${repo}.git`
	});
	await git.writeRef({
		"fs": fs,
		"dir": dir,
		"ref": "refs/remotes/origin/main",
		"value": oid
	});

	const collected = [];
	const walk = (at) => {
		for (const name of fs.readdirSync(at)) {
			const full = `${at}/${name}`;

			if (fs.statSync(full).isDirectory()) {
				walk(full);
			} else {
				collected.push({
					"path": `${ROOT}${full.slice(dir.length)}`,
					"bytes": new Uint8Array(fs.readFileSync(full))
				});
			}
		}
	};

	walk(dir);

	return collected;
}

test("three-way merges: both sides' lines, or both marked", () => {
	assert.deepEqual(mergeText("a\nb\nc\n", "A\nb\nc\n", "a\nb\nC\n"), { "text": "A\nb\nC\n", "clean": true });
	assert.deepEqual(mergeText("a\n", "ours\n", "theirs\n"), { "text": "<<<<<<< unpushed\nours\n=======\ntheirs\n>>>>>>> GitHub\n", "clean": false });
});

test("settling one file: GitHub's unchanged takes ours, a deletion included; both changed merges; ours deleted against theirs changed keeps theirs", () => {
	const [base, ours, theirs] = [
		encode("a\nb\nc\n"),
		encode("a\nb\nC\n"),
		encode("A\nb\nc\n")
	];

	assert.deepEqual(settle(base, ours, base), { "outcome": "restored", "write": ours });
	assert.deepEqual(settle(base, undefined, base), { "outcome": "restored", "remove": true });
	assert.deepEqual(settle(base, ours, ours), { "outcome": "same" });
	assert.equal(new TextDecoder().decode(settle(base, ours, theirs).write), "A\nb\nC\n");
	assert.equal(settle(base, ours, theirs).outcome, "merged");
	assert.deepEqual(settle(base, undefined, theirs), { "outcome": "conflict" });
	assert.equal(settle(undefined, encode("new\n"), undefined).outcome, "restored", "a file only we made");
});

test("loading another repository keeps what isn't pushed; loading it again brings it back over GitHub's changes", async () => {
	fs.rmSync(ROOT, { "recursive": true, "force": true });
	fs.mkdirSync(ROOT, { "recursive": true });

	await openProject(vscode, ROOT, log, { "files": await cloneOf("someone/thing", { "a.txt": "one\ntwo\nthree\n", "c.txt": "c\n", "gone.txt": "gone\n" }), "replace": true });

	// (unpushed: an edit, a new file, a deletion, a commit not pushed, and the edit's Automerge history)
	fs.writeFileSync(`${ROOT}/a.txt`, "one\ntwo\nthree, edited here\n");
	fs.writeFileSync(`${ROOT}/new.txt`, "made here\n");
	fs.rmSync(`${ROOT}/gone.txt`);
	fs.writeFileSync(`${ROOT}/b.txt`, "committed, not pushed\n");
	await git.add({ "fs": fs, "dir": ROOT, "filepath": "b.txt" });
	await git.commit({
		"fs": fs,
		"dir": ROOT,
		"message": "local",
		"author": author
	});
	fs.mkdirSync(`${ROOT}/.silo/local/edit-history`, { "recursive": true });
	fs.writeFileSync(`${ROOT}/.silo/local/edit-history/a.txt.bin`, new Uint8Array([1, 2, 3]));
	fs.mkdirSync(`${ROOT}/.silo/runs`, { "recursive": true });
	fs.writeFileSync(`${ROOT}/.silo/runs/local.jsonl`, "{}\n");

	await openProject(vscode, ROOT, log, { "files": await cloneOf("other/repo", { "x.txt": "x\n" }), "replace": true });

	assert.equal(fs.existsSync(`${ROOT}/a.txt`), false, "the other repository is what's open");
	assert.deepEqual(JSON.parse(read(keptPath(ROOT, "someone/thing"))).files.map(({ path }) => path), [
		".silo/runs/local.jsonl",
		"a.txt",
		"b.txt",
		"gone.txt",
		"new.txt"
	]);
	assert.equal(fs.existsSync(`${ROOT}/.silo/runs`), false, "the first repository's records stay out of the other");
	assert.equal(fs.existsSync(keptPath(ROOT, "other/repo")), false, "nothing of a repository with nothing unpushed");

	// (meanwhile, GitHub's a.txt changed on another line, and its c.txt)
	await openProject(vscode, ROOT, log, { "files": await cloneOf("someone/thing", { "a.txt": "one, from GitHub\ntwo\nthree\n", "c.txt": "c from GitHub\n", "gone.txt": "gone\n" }), "replace": true });

	assert.equal(read(`${ROOT}/a.txt`), "one, from GitHub\ntwo\nthree, edited here\n", "merged");
	assert.equal(read(`${ROOT}/new.txt`), "made here\n");
	assert.equal(read(`${ROOT}/.silo/runs/local.jsonl`), "{}\n");
	assert.equal(read(`${ROOT}/b.txt`), "committed, not pushed\n", "a commit not pushed comes back as a change");
	assert.equal(read(`${ROOT}/c.txt`), "c from GitHub\n");
	assert.equal(fs.existsSync(`${ROOT}/gone.txt`), false);
	assert.deepEqual([
		...fs.readFileSync(`${ROOT}/.silo/local/edit-history/a.txt.bin`)
	], [1, 2, 3], "its edit history with it");
	assert.equal(fs.existsSync(keptPath(ROOT, "someone/thing")), false, "kept until it's back");
	assert.equal(shown.at(-1), "someone/thing's 5 unpushed changes are back; 1 file merged with GitHub's changes.");
});

test("the message names what to settle", () => {
	assert.equal(restoredMessage({
		"repo": "o/r",
		"restored": ["a"],
		"merged": [],
		"conflicts": []
	}), "o/r's 1 unpushed change is back.");
	assert.equal(restoredMessage({
		"repo": "o/r",
		"restored": [],
		"merged": [],
		"conflicts": ["a.ts"]
	}), "o/r's 1 unpushed change is back; 1 file with conflicts to settle: a.ts.");
});
