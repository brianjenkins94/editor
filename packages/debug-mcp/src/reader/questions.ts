import type { Feature } from "@brianjenkins94/backlog";
import type { Logger } from "@brianjenkins94/util/logger";
import * as path from "node:path";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { log } from "@brianjenkins94/util/logger";
import { askHaiku } from "./haiku";

export interface Question {
	// `product`: something still to be decided; `go-ahead`: only whether to go on.
	"kind": "go-ahead" | "product";
	// The feature it's about, or "" when none fits.
	"feature": string;
	// The question as the feature's record would hold it, standing on its own.
	"text": string;
}

const SORTED = {
	"type": "object",
	"properties": {
		"questions": {
			"type": "array",
			"items": {
				"type": "object",
				"properties": {
					"index": { "type": "integer" },
					"kind": {
						"enum": ["product", "go-ahead"]
					},
					"feature": { "type": "string" },
					"text": { "type": "string" }
				},
				"required": ["index", "kind", "feature", "text"]
			}
		}
	},
	"required": ["questions"]
};

const ANSWERED = {
	"type": "object",
	"properties": {
		"answered": {
			"type": "array",
			"items": { "type": "integer" }
		}
	},
	"required": ["answered"]
};

const numbered = (lines: string[]) => lines.map((line, index) => `[${index}] ${line}`);

async function featuresOf(root: string) {
	const folder = path.join(root, ".backlog", "features");
	const names = (await fs.readdir(folder)).filter((name) => name.endsWith(".json"));

	return Promise.all(names.map(async (name) => ({
		"id": name.slice(0, name.indexOf(" - ")),
		"file": path.join(folder, name),
		"record": JSON.parse(await fs.readFile(path.join(folder, name))) as Feature
	})));
}

export async function sortQuestions(root: string, reply: string, asks: string[]): Promise<Question[]> {
	const features = await featuresOf(root);
	const { questions } = await askHaiku<{ "questions": (Question & { "index": number })[] }>([
		"Below is an agent's reply to a person, the questions it asks them, numbered, and the features of the software project they're working on.",
		"For each question, say:",
		"- `kind`: `product` when it asks something about the product that's still to be decided; `go-ahead` when it only asks whether to go ahead with something.",
		"- `feature`: for a `product` question, the id of the feature it's about, from the list; \"\" when none fits, or for a `go-ahead`.",
		"- `text`: for a `product` question, the question rewritten to stand alone in that feature's record: what the thing is, and what's to be decided. \"\" for a `go-ahead`.",
		"",
		"The reply:",
		reply,
		"",
		"Questions:",
		...numbered(asks),
		"",
		"Features:",
		...features.map((feature) => `${feature.id}: ${feature.record.title}`)
	].join("\n"), SORTED);

	return asks.map(function(ask, index) {
		const sorted = questions.find((question) => question.index === index);

		// (one Haiku left out is a go-ahead, so nothing is recorded that it didn't sort)
		return {
			"kind": sorted?.kind ?? "go-ahead",
			"feature": features.some((feature) => feature.id === sorted?.feature)
				? sorted.feature
				: "",
			"text": sorted?.text ?? ask
		};
	});
}

export async function answeredBy(said: string, questions: string[]): Promise<number[]> {
	const { answered } = await askHaiku<{ "answered": number[] }>([
		"A person is writing to an agent. Below are questions the agent asked earlier that the person said they'd answer later, then the person's new message.",
		"List the indexes of the questions the new message answers or settles. Leave out one it only mentions.",
		"",
		"Questions:",
		...numbered(questions),
		"",
		"The person's new message:",
		said
	].join("\n"), ANSWERED);

	return answered;
}

function idOf(text: string, taken: string[]) {
	const id = text.toLowerCase().replaceAll(/[^\da-z\s]/gu, "").split(/\s+/u).filter((word) => word !== "").slice(0, 4).join("-");
	let free = id;

	for (let count = 2; taken.includes(free); count += 1) {
		free = id + "-" + count;
	}

	return free;
}

export async function recordQuestions(root: string, questions: Pick<Question, "feature" | "text">[], parent: Logger = log) {
	using span = parent.span("debug-mcp.reader.questions.record");
	// (here, so a debug-mcp installed without backlog still starts)
	const { format } = await import("@brianjenkins94/backlog");

	for (const { file, id, record } of await featuresOf(root)) {
		const kept = record["questions"] ?? [];
		const added = questions.filter((question) => question.feature === id && !kept.some(({ text }) => text === question.text));

		for (const { text } of added) {
			kept.push({
				"id": idOf(text, kept.map((question) => question.id)),
				"text": text
			});
		}

		if (added.length > 0) {
			await fs.writeFile(file, format({ ...record, "questions": kept }, "feature", span));
		}
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const root = await fs.mkdtemp(path.join(fs.tmpdir(), "reader-questions-"));
	const file = path.join(root, ".backlog", "features", "F-36 - debug-mcp.json");
	const record = { "title": "debug-mcp", "why": "An agent reads the live editor over MCP.", "untested": "Not yet." };

	try {
		await fs.mkdir(path.dirname(file), { "recursive": true });
		await fs.writeFile(file, JSON.stringify(record));

		const first = { "feature": "F-36", "text": "Where is a session's timeline kept, .silo or a record?" };
		const second = { "feature": "F-36", "text": "Where is a session's transcript kept?" };

		await recordQuestions(root, [first, second]);
		// Copying the replies again records nothing twice.
		await recordQuestions(root, [first]);

		assert.equal(await fs.readFile(file), JSON.stringify({
			"title": record.title,
			"why": record.why,
			"questions": [
				{ "id": "where-is-a-sessions", "text": first.text },
				{ "id": "where-is-a-sessions-2", "text": second.text }
			],
			"untested": record.untested
		}, undefined, 2) + "\n");
	} finally {
		await fs.rm(root, { "recursive": true, "force": true });
	}
}
