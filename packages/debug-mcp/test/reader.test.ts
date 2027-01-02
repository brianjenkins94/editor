// The session reader (src/reader), from the transcripts Claude Code keeps to what its page is given.
import type { ReaderState } from "../src/reader";
import * as assert from "node:assert/strict";
import * as path from "node:path";
import { test } from "node:test";
import * as fs from "@brianjenkins94/util/fs";
import { createDebugMcp } from "../src/server";

process.env["DEBUG_MCP_USAGE_FILE"] = "none";
// (no test asks Haiku)
delete process.env["CLAUDE_CODE_OAUTH_TOKEN"];

function said(at: string, text: string) {
	return {
		"type": "user",
		"timestamp": at,
		"origin": { "kind": "human" },
		"message": { "content": text }
	};
}

function replied(at: string, text: string, reason: string) {
	return {
		"type": "assistant",
		"timestamp": at,
		"message": {
			"content": [
				{ "type": "text", "text": text }
			],
			"stop_reason": reason
		}
	};
}

const jsonl = (lines: object[]) => lines.map((line) => JSON.stringify(line) + "\n").join("");

async function withReader(callback: (reader: { "post": (origin?: string) => Promise<Response>; "write": (folder: string, session: string, lines: object[]) => Promise<void>; "add": (folder: string, session: string, text: string) => Promise<void> }) => Promise<void>) {
	const projects = await fs.mkdtemp(path.join(fs.tmpdir(), "reader-"));
	const debugMcp = createDebugMcp({
		"port": 0,
		"cdp": false,
		"reader": { "root": "/code/editor", "projects": projects }
	});
	const own = `http://localhost:${String(await debugMcp.whenListening)}`;

	try {
		await callback({
			"post": (origin = own) => fetch(own + "/reader/state", {
				"method": "POST",
				"headers": { "origin": origin },
				"body": "{}"
			}),
			"write": async function(folder, session, lines) {
				await fs.mkdir(path.join(projects, folder), { "recursive": true });
				await fs.writeFile(path.join(projects, folder, session + ".jsonl"), jsonl(lines));
			},
			"add": (folder, session, text) => fs.appendFile(path.join(projects, folder, session + ".jsonl"), text)
		});
	} finally {
		await debugMcp.close();
		await fs.rm(projects, { "recursive": true, "force": true });
	}
}

test("the reader shows the reply to your last message, in whichever session and worktree you sent it", async () => {
	await withReader(async ({ post, write }) => {
		await write("-code-editor--claude-worktrees-reader", "mine", [
			said("2026-12-09T10:00:00.000Z", "move it"),
			replied("2026-12-09T10:01:00.000Z", "Moved.", "end_turn"),
			{
				"type": "attachment",
				"timestamp": "2026-12-09T10:02:00.000Z",
				"attachment": {
					"type": "queued_command",
					"origin": { "kind": "human" },
					"prompt": "and push"
				}
			},
			replied("2026-12-09T10:03:00.000Z", "The branch is ready.", "tool_use"),
			{
				"type": "user",
				"timestamp": "2026-12-09T10:04:00.000Z",
				"message": {
					"content": [
						{ "type": "tool_result", "content": "pushed" }
					]
				}
			},
			replied("2026-12-09T10:05:00.000Z", "It's pushed. Should I delete the branch?", "end_turn")
		]);
		// (another session, working on its own since, and another project's)
		await write("-code-editor", "other", [
			said("2026-12-09T09:00:00.000Z", "do the plan"),
			replied("2026-12-09T11:00:00.000Z", "Still going.", "tool_use")
		]);
		await write("-code-editor-contrib", "elsewhere", [
			said("2026-12-09T12:00:00.000Z", "hello")
		]);

		const state = await (await post()).json() as ReaderState;

		assert.equal(state.session, "mine");
		assert.equal(state.turn.said, "and push");
		assert.equal(state.turn.ended, true);
		assert.deepEqual(state.marked.sentences.map((sentence) => [sentence.text, sentence.tier]), [
			["The branch is ready.", "dimmed"],
			["It's pushed.", "plain"],
			["Should I delete the branch?", "highlighted"]
		]);
	});
});

test("only the reader's own page is given a transcript", async () => {
	await withReader(async ({ post, write }) => {
		await write("-code-editor", "mine", [
			said("2026-12-09T10:00:00.000Z", "move it")
		]);

		assert.equal((await post()).status, 200);
		assert.equal((await post("http://localhost:5173")).status, 403);
		assert.equal((await post("https://brianjenkins94.github.io")).status, 403);
	});
});

test("each turn says what it took, as its transcript is added to, however the last line was cut", async () => {
	await withReader(async ({ post, write, add }) => {
		const costs = async () => ((await (await post()).json()) as ReaderState).turns.map(({ cost, ms }) => [
			cost.written,
			cost.tools.map(({ name, calls, failed }) => [name, calls, failed]),
			ms
		]);
		const asked = JSON.stringify({
			"type": "assistant",
			"timestamp": "2026-12-09T10:00:10.000Z",
			"message": {
				"id": "one",
				"usage": { "input_tokens": 9, "output_tokens": 30 },
				"content": [
					{ "type": "tool_use", "id": "a", "name": "Read", "input": {} }
				]
			}
		}) + "\n";

		await write("-code-editor", "mine", [
			said("2026-12-09T10:00:00.000Z", "read it — now")
		]);
		await add("-code-editor", "mine", asked.slice(0, 50));
		assert.deepEqual(await costs(), [[0, [], 0]]);

		await add("-code-editor", "mine", asked.slice(50) + jsonl([
			{
				"type": "user",
				"timestamp": "2026-12-09T10:00:12.000Z",
				"message": {
					"content": [
						{ "type": "tool_result", "tool_use_id": "a", "content": "no such file", "is_error": true }
					]
				}
			}
		]));
		// (asked twice at once, nothing's counted twice)
		assert.deepEqual(await Promise.all([costs(), costs()]), [
			[[30, [["Read", 1, 1]], 12_000]],
			[[30, [["Read", 1, 1]], 12_000]]
		]);
	});
});
