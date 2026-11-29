/**
 * Edit history (workbench/edit-history.ts) keeps an Automerge document for every text file changed since HEAD, whoever
 * wrote it: an editor's typing, or a write the workspace reports (`workspace.changed`: the terminal, git, a tool), and
 * a document's text is the file's. A deleted file's document says it's gone; a binary file, `.silo/` and a file that's
 * HEAD's have none. VS Code's API stood in for what it reaches; on zen-fs's in-memory filesystem.
 *
 *   node --import tsx --test test/edit-history.test.mjs
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import * as Automerge from "@automerge/automerge";
import { createHub, createRpcClient } from "@brianjenkins94/hub";
import { fs } from "@zenfs/core";
import * as git from "isomorphic-git";

const { installEditHistory, lineGroups, readHistory, spacedOnly } = await import("../workbench/edit-history.ts");
const { WORKSPACE_CHANGED } = await import("../shared/workspace-changes.ts");

const ROOT = "/workspace";

function nothing() {
	return {
		"dispose": () => undefined
	};
}

const vscode = {
	"workspace": {
		"textDocuments": [],
		"onDidChangeTextDocument": nothing,
		"onWillSaveTextDocument": nothing,
		"onDidSaveTextDocument": nothing
	}
};
const log = {
	"info": () => undefined,
	"warn": () => undefined,
	"error": () => undefined,
	"span": async (_name, _attrs, body) => body({
		"end": () => undefined
	})
};

async function eventually(what, check) {
	for (let tries = 0; tries < 100; tries += 1) {
		const found = await check();

		if (found !== undefined) {
			return found;
		}

		await new Promise((resolve) => {
			setTimeout(resolve, 50);
		});
	}

	assert.fail(`never: ${what}`);
}

async function docOf(path) {
	const bytes = await readHistory(path);

	return bytes === null
		? undefined
		: Automerge.load(bytes);
}

test("every text file written since HEAD has a history whose text is the file's, whoever wrote it", async () => {
	fs.rmSync(ROOT, { "recursive": true, "force": true });
	fs.mkdirSync(ROOT, { "recursive": true });
	await git.init({ "fs": fs, "dir": ROOT, "defaultBranch": "main" });

	for (const [path, text] of Object.entries({ "README.md": "one\n", "gone.md": "here\n", "same.md": "same\n" })) {
		fs.writeFileSync(`${ROOT}/${path}`, text);
		await git.add({ "fs": fs, "dir": ROOT, "filepath": path });
	}

	const pushed = await git.commit({
		"fs": fs,
		"dir": ROOT,
		"message": "HEAD",
		"author": { "name": "test", "email": "test@example.com" }
	});

	await git.writeRef({ "fs": fs, "dir": ROOT, "ref": "refs/remotes/origin/main", "value": pushed });

	const hub = createHub({ "id": "workbench" });

	installEditHistory(vscode, hub, {}, log);

	const wrote = (changes) => {
		hub.publish(WORKSPACE_CHANGED, changes.map(([path, type]) => ({ "path": `${ROOT}/${path}`, "type": type })));
	};

	fs.writeFileSync(`${ROOT}/README.md`, "one\ntwo\n");
	fs.writeFileSync(`${ROOT}/notes.txt`, "made in the terminal\n");
	fs.rmSync(`${ROOT}/gone.md`);
	fs.writeFileSync(`${ROOT}/same.md`, "same\n");
	fs.writeFileSync(`${ROOT}/image.png`, new Uint8Array([137, 80, 78, 71, 0, 1]));
	fs.mkdirSync(`${ROOT}/.silo/runs`, { "recursive": true });
	fs.writeFileSync(`${ROOT}/.silo/runs/x.jsonl`, "{}\n");
	wrote([
		["README.md", "changed"],
		["notes.txt", "added"],
		["gone.md", "deleted"],
		["same.md", "changed"],
		["image.png", "added"],
		[".silo/runs/x.jsonl", "added"]
	]);

	assert.equal((await eventually("README.md's history", async () => docOf("README.md"))).text, "one\ntwo\n", "a Markdown file, not only code");
	assert.equal((await eventually("notes.txt's history", async () => docOf("notes.txt"))).text, "made in the terminal\n");

	const gone = await eventually("gone.md's history", async () => docOf("gone.md"));

	assert.deepEqual({ "text": gone.text, "gone": gone.gone }, { "text": "", "gone": true });
	assert.equal(await readHistory("same.md"), null, "a file that's HEAD's has none");
	assert.equal(await readHistory("image.png"), null, "a binary file has none");
	assert.equal(await readHistory(".silo/runs/x.jsonl"), null, ".silo has none");

	// (made again: not gone, and the whole way there kept)
	fs.writeFileSync(`${ROOT}/gone.md`, "back\n");
	wrote([
		["gone.md", "added"]
	]);

	const back = await eventually("gone.md made again", async () => {
		const doc = await docOf("gone.md");

		return doc?.text === "back\n"
			? doc
			: undefined;
	});

	assert.equal(back.gone, undefined);
	assert.deepEqual(Automerge.getHistory(back).map(({ snapshot }) => snapshot.text), ["here\n", "", "back\n"]);

	// (what Changes' Your edits shows of them: a file that isn't code by its lines, a deleted one as deleted)
	const chunks = async (path) => createRpcClient(hub).request("history.chunks", { "path": path }, { "timeoutMs": 10_000 });

	assert.deepEqual((await chunks("README.md")).groups.map(({ label, kind, startLine }) => [label, kind, startLine]), [["two", "lines", 2]]);
	fs.rmSync(`${ROOT}/gone.md`);
	wrote([["gone.md", "deleted"]]);
	await eventually("gone.md deleted again", async () => (await docOf("gone.md"))?.gone);
	assert.deepEqual((await chunks("gone.md")).groups.map(({ label, kind }) => [label, kind]), [["Deleted", "file"]]);

	// (committed here but not pushed: still there, since Your edits counts from the push)
	await git.add({ "fs": fs, "dir": ROOT, "filepath": "README.md" });
	await git.commit({ "fs": fs, "dir": ROOT, "message": "local", "author": { "name": "test", "email": "test@example.com" } });
	assert.deepEqual((await chunks("README.md")).groups.map(({ label }) => label), ["two"]);
});

test("a file's bursts, grouped by the lines they changed in its text now", () => {
	const chain = ["# Title\n\nintro\n\nend\n", "# Title\n\nintro, longer\n\nend\n", "# Title\n\nintro, longer still\n\nend\nadded\n", "# Title\n\nintro, longer still\n\nend\nadded\n"];

	assert.deepEqual(lineGroups(chain), {
		"groups": [
			{ "label": "intro, longer still", "kind": "lines", "startLine": 3, "endLine": 3, "edits": 2, "nodeIds": [] },
			{ "label": "added", "kind": "lines", "startLine": 6, "endLine": 6, "edits": 1, "nodeIds": [] }
		],
		"folded": [],
		"bursts": 3,
		"cosmetic": 0
	});
	assert.deepEqual(lineGroups(["a\nb\nc\n", "a\nc\n"]).groups.map(({ label, startLine }) => [label, startLine]), [["(lines removed)", 2]], "a removal, at the line after it");
	assert.deepEqual(lineGroups(["a\nb\n", "a\n\n\nb\n"]).groups.map(({ label }) => label), ["(blank lines)"]);
	assert.deepEqual(lineGroups(["a\n\n\n", "a\n"]).groups.map(({ label }) => label), ["(lines removed)"]);
});

test("a burst that only spaced the text is cosmetic: not counted where a real one reached, folded where only it did", () => {
	const chain = ["# Title\n\nkept\n\nbody\n", "# Title\n\nkept\n\nbody, edited\n", "#  Title\n\nkept\n\nbody, edited\n", "#  Title\n\nkept\n\nbody, edited again\n"];
	const cosmetic = spacedOnly(chain);

	assert.deepEqual(cosmetic, [false, true, false]);

	const grouped = lineGroups(chain, cosmetic);

	assert.deepEqual(grouped.groups.map(({ label, edits }) => [label, edits]), [["body, edited again", 2]]);
	assert.deepEqual(grouped.folded.map(({ label, kind, startLine, endLine }) => [label, kind, startLine, endLine]), [["#  Title", "cosmetic", 1, 1]]);
	assert.equal(grouped.cosmetic, 1);
});
