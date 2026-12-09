import type { Session, Turn } from "./transcript";
import { askHaiku } from "./haiku";
import { replyOf } from "./transcript";

export interface Topic {
	"at": string;
	"type": "clarification" | "decision" | "work";
	"name": string;
	"original": string;
}

interface Timeline {
	"topics": Topic[];
	// The turns read so far, and the one the open topic started at.
	"read": number;
	"from": number;
	"reading": number;
	"queue": Promise<void>;
	"trouble": string;
}

// A timeline starts from the last few messages: the whole session would take a call for each.
const FIRST = 5;

const SCHEMA = {
	"type": "object",
	"properties": {
		"topic": {
			"enum": ["same", "new"]
		},
		"type": {
			"enum": ["work", "clarification", "decision"]
		},
		"name": { "type": "string" }
	},
	"required": ["topic", "type", "name"]
};

function promptOf(open: Topic | undefined, since: Turn[], said: string) {
	return [
		"You keep a timeline of a conversation between a person and an agent working on software: one line per topic.",
		open === undefined
			? "The timeline is empty."
			: `The open line is: ${open.type}: ${open.name}`,
		"",
		...since.length === 0
			? []
			: [
					open === undefined
						? "What came just before:"
						: "The conversation since that topic started:",
					""
				],
		...since.flatMap((turn) => [
			"The person said:",
			turn.said,
			"",
			"The agent replied:",
			replyOf(turn),
			""
		]),
		"The person now says:",
		said,
		"",
		"Decide whether the person's new message carries on the open line's topic (`same`) or starts another (`new`).",
		"- It starts a new topic when it turns to a different thing to build, decide or understand, even one that builds on the last.",
		"- It carries on the topic when it answers a question, corrects, refines, approves or asks about the same thing.",
		"Then give the line as it should read now: its `type` and its `name`.",
		"- `work`: something is being built, changed or fixed.",
		"- `clarification`: the topic is being talked through, asked about or explained.",
		"- `decision`: the person settled something.",
		"The name is a plain statement of under ten words, saying where the topic stands, like \"Haiku runs on the subscription, not the API\"."
	].join("\n");
}

export function timelines() {
	const kept = new Map<string, Timeline>();

	async function read(timeline: Timeline, turns: Turn[], index: number) {
		const open = timeline.topics.at(-1);
		const answer = await askHaiku<{ "topic": "new" | "same"; "type": Topic["type"]; "name": string }>(promptOf(open, turns.slice(timeline.from, index), turns[index].said), SCHEMA);

		// Only the open line changes; a new topic freezes it, and each keeps the name it started with.
		if (answer.topic === "same" && open !== undefined) {
			open.type = answer.type;
			open.name = answer.name;
		} else {
			timeline.topics.push({
				"at": turns[index].at,
				"type": answer.type,
				"name": answer.name,
				"original": answer.name
			});
			timeline.from = index;
		}
	}

	return function timelineOf({ id, turns }: Session): Pick<Timeline, "reading" | "topics" | "trouble"> {
		const start = Math.max(0, turns.length - FIRST);
		const timeline = kept.get(id) ?? {
			"topics": [],
			"read": start,
			"from": Math.max(0, start - 1),
			"reading": 0,
			"queue": Promise.resolve(),
			"trouble": ""
		};

		kept.set(id, timeline);

		for (; timeline.read < turns.length; timeline.read += 1) {
			const index = timeline.read;

			timeline.reading += 1;
			timeline.queue = timeline.queue.then(async function() {
				try {
					await read(timeline, turns, index);
					timeline.trouble = "";
				} catch (error) {
					timeline.trouble = error.message;
				}

				timeline.reading -= 1;
			});
		}

		return { "topics": timeline.topics, "reading": timeline.reading, "trouble": timeline.trouble };
	};
}
