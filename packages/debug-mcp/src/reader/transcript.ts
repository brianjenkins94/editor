import type { Spent } from "./cost";
import type { Message } from "./marks";
import * as os from "node:os";
import * as path from "node:path";
import * as fs from "@brianjenkins94/util/fs";
import { counter, nothingSpent } from "./cost";

export interface Turn {
	"at": string;
	"until": string;
	"said": string;
	"replied": Message[];
	"ended": boolean;
	"spent": Spent;
}

export interface Session {
	"id": string;
	"turns": Turn[];
}

interface Read { "bytes": number; "turns": Turn[]; "counter": ReturnType<typeof counter> }

const NEWLINE = 10;
// What's read of a transcript: most of one is Claude Code's own bookkeeping.
const LINES = /"type":"(?:assistant|user)"|"compact_boundary"|"queued_command"/u;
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

function addTo({ turns, "counter": { count } }: Read, line) {
	if (line.isSidechain === true) {
		return;
	}

	const said = saidOn(line);

	if (said === "" && turns.length > 0) {
		count(line, turns.at(-1).spent);
		turns.at(-1).until = line.timestamp;
	}

	const turn = turns.at(-1);

	if (said !== "") {
		turns.push({
			"at": line.timestamp,
			"until": line.timestamp,
			"said": said,
			"replied": [],
			"ended": false,
			"spent": nothingSpent()
		});
		count(line, turns.at(-1).spent);
	} else if (line.type === "assistant" && turn !== undefined) {
		const text = textOf(line.message.content);

		if (text !== "") {
			turn.replied.push({ "text": text, "note": line.message.stop_reason === "tool_use" });
		}

		turn.ended = line.message.stop_reason === "end_turn";
	}
}

export function replyOf(turn: Pick<Turn, "replied">) {
	return turn.replied.map((message) => message.text).join("\n\n");
}

// The lines written since it was last read. A session of weeks is a gigabyte, more than a string can hold, so it's read
// a piece at a time. (the last line is still being written until its newline is)
async function readOn(read: Read, file: string) {
	let rest = Buffer.alloc(0);

	for await (const chunk of fs.createReadStream(file, { "start": read.bytes, "highWaterMark": 1024 * 1024 })) {
		const bytes = Buffer.concat([rest, chunk]);
		let from = 0;

		for (let to = bytes.indexOf(NEWLINE); to !== -1; to = bytes.indexOf(NEWLINE, from)) {
			const line = bytes.toString("utf8", from, to);

			if (LINES.test(line)) {
				addTo(read, JSON.parse(line));
			}

			from = to + 1;
		}

		read.bytes += from;
		rest = bytes.subarray(from);
	}

	read.counter.settle();
}

// The session the person last wrote to, which isn't the one last written: another may be working on its own.
export function sessions(root: string, projects = path.join(os.homedir(), ".claude", "projects")) {
	const kept = new Map<string, Read & { "reading": Promise<void> }>();

	// (one reading at a time, as a second would count the same lines again)
	async function turnsIn(file: string) {
		const id = path.basename(file, ".jsonl");
		const read = kept.get(id) ?? {
			"bytes": 0,
			"turns": [],
			"counter": counter(),
			"reading": Promise.resolve()
		};

		kept.set(id, read);
		read.reading = read.reading.catch(() => undefined).then(() => readOn(read, file));
		await read.reading;

		return read.turns;
	}

	return async function latest(): Promise<Session | undefined> {
		let found: Session | undefined;

		for (const { file, written } of (await transcriptsOf(root, projects)).toSorted((one, other) => other.written - one.written)) {
			// (nothing was said in a transcript after it was last written)
			if (found !== undefined && written < Date.parse(found.turns.at(-1).at)) {
				break;
			}

			const turns = await turnsIn(file);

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
