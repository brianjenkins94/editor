import type { Message } from "./marks";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "@brianjenkins94/util/fs";

export interface Turn {
	"at": string;
	"said": string;
	"replied": Message[];
	"ended": boolean;
}

export interface Session {
	"id": string;
	"turns": Turn[];
}

const WORKTREE = /[\\/]\.claude[\\/]worktrees[\\/][^\\/]+$/u;

// Claude Code keeps a folder's transcripts under the folder's path, and moves a session's as it enters a worktree.
async function transcriptsOf(root: string, projects: string) {
	const name = root.replace(WORKTREE, "").replaceAll(/[^\dA-Z]/giu, "-");

	if (!fs.existsSync(projects)) {
		return [];
	}

	const folders = (await fs.readdir(projects)).filter((folder) => folder === name || folder.startsWith(name + "--claude-worktrees-"));
	const files = await Promise.all(folders.map(async (folder) => (await fs.readdir(path.join(projects, folder))).filter((file) => file.endsWith(".jsonl")).map((file) => path.join(projects, folder, file))));

	return Promise.all(files.flat().map(async (file) => ({ "file": file, "written": (await fs.stat(file)).mtimeMs })));
}

function textOf(content): string {
	return typeof content === "string"
		? content
		: (content ?? []).filter((block) => block.type === "text").map((block) => block.text).join("\n\n");
}

// What the person typed: a message of its own, or one sent while the agent was working, which is kept as an attachment.
function saidOn(line): string {
	const said = line.type === "attachment" && line.attachment.type === "queued_command" && line.attachment.origin?.kind === "human"
		? textOf(line.attachment.prompt)
		: line.type === "user" && line.origin?.kind === "human" && line.isMeta !== true
			? textOf(line.message.content)
			: "";

	// (a command they ran, or its output, is in tags)
	return said.startsWith("<")
		? ""
		: said;
}

function addTo(turns: Turn[], line) {
	if (line.isSidechain === true) {
		return;
	}

	const said = saidOn(line);
	const turn = turns.at(-1);

	if (said !== "") {
		turns.push({
			"at": line.timestamp,
			"said": said,
			"replied": [],
			"ended": false
		});
	} else if (line.type === "assistant" && turn !== undefined) {
		const text = textOf(line.message.content);

		if (text !== "") {
			turn.replied.push({ "text": text, "note": line.message.stop_reason === "tool_use" });
		}

		turn.ended = line.message.stop_reason === "end_turn";
	}
}

export function replyOf(turn: Turn) {
	return turn.replied.map((message) => message.text).join("\n\n");
}

// The session the person last wrote to, which isn't the one last written: another may be working on its own.
export function sessions(root: string, projects = path.join(os.homedir(), ".claude", "projects")) {
	const read = new Map<string, { "written": number; "lines": number; "turns": Turn[] }>();

	async function turnsIn(file: string, written: number) {
		const id = path.basename(file, ".jsonl");
		const kept = read.get(id) ?? { "written": 0, "lines": 0, "turns": [] };

		read.set(id, kept);

		if (kept.written !== written) {
			const lines = (await fs.readFile(file)).split("\n");

			// (the last line is still being written until its newline is)
			for (const line of lines.slice(kept.lines, -1)) {
				addTo(kept.turns, JSON.parse(line));
			}

			kept.lines = lines.length - 1;
			kept.written = written;
		}

		return kept.turns;
	}

	return async function latest(): Promise<Session | undefined> {
		let found: Session | undefined;

		for (const { file, written } of (await transcriptsOf(root, projects)).toSorted((one, other) => other.written - one.written)) {
			// (nothing was said in a transcript after it was last written)
			if (found !== undefined && written < Date.parse(found.turns.at(-1).at)) {
				break;
			}

			const turns = await turnsIn(file, written);

			if (turns.length > 0 && (found === undefined || turns.at(-1).at > found.turns.at(-1).at)) {
				found = {
					"id": path.basename(file, ".jsonl"),
					"turns": turns
				};
			}
		}

		return found;
	};
}
