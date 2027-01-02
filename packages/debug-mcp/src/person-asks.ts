import type { Jobs, Question, Step, Value } from "@brianjenkins94/util/jobs";
import type { ServerExtension } from "@modelcontextprotocol/server";
import * as fs from "@brianjenkins94/util/fs";
import { createJobs } from "@brianjenkins94/util/jobs";
import { until } from "@brianjenkins94/util/until";
import { EventsExtension } from "@modelcontextprotocol/server/ext/events";
import * as path from "node:path";
import { z } from "zod";

export const QUESTIONS_WAITING = "questions.waiting";

const ASKED_WITHIN_MS = 5000;
// (whoever it was given to may have gone without answering)
const AGAIN_MS = 10 * 60_000;

// A question's job asks the agent first, then keeps what it said until the person lets it go.
const ANSWER = "answer";
const READ = "read";

// What they had in front of them as they asked: editor_state's `active`.
export interface Looking { "path": string; "line": number; "selected": { "from": number; "to": number; "text": string }[] }

export interface PersonAsked { "id": string; "at": number; "text": string; "looking"?: Looking; "answer"?: string }

interface Given { "from": "person"; "text": string; "tab"?: string }

export interface PersonAsks {
	// Those that wait for the agent.
	"jobs": Pick<Jobs, "answer" | "list">;
	// Oldest first, answered or not.
	"list": () => Promise<PersonAsked[]>;
	// (asked again under the same `key`, it's the same question)
	"ask": (text: string, key: string, tab?: string) => Promise<void>;
	// Let go, and taken back if it still waits.
	"drop": (id: string) => Promise<void>;
	// How many sessions are told as one is asked.
	"listening": () => number;
	"events": ServerExtension;
	"close": () => Promise<void>;
}

async function storageAt(file: string) {
	const { SQLiteStorage } = await import("reflow-ts/sqlite-node-builtin");

	await fs.mkdir(path.dirname(file), { "recursive": true });

	return new SQLiteStorage(file);
}

// What the person asks their agent from the editor (F-280), kept in `file`, so a question outlives the debug-mcp it was
// asked of. An event tells a session that subscribes only how many wait, so it can hand each to a subagent of its own, and
// one that doesn't hears with its next tool's answer, as of any job.
export function personAsks(lookingAt: (tab: string | undefined) => Promise<Looking | undefined>, file?: string): PersonAsks {
	const told = new Set<string>();
	const events = new EventsExtension();
	let made: ReturnType<typeof make> | undefined;

	async function make() {
		const storage = file === undefined
			? undefined
			: await storageAt(file);
		const jobs = createJobs({
			"question": async function({ text, tab }: Given, step: Step) {
				const looking = await step.run("looking", undefined, async () => (await lookingAt(tab) ?? null) as unknown as Value) as unknown as Looking | null;
				const about = looking === null
					? {}
					: { "looking": looking };
				const { answer } = await step.ask(ANSWER, { "text": text, ...about } as Question);

				await step.ask(READ, { "text": answer, ...about } as Question);
			}
		}, { "storage": storage });

		return {
			"jobs": jobs,
			"close": async function() {
				await jobs.close();
				storage?.close();
			}
		};
	}

	// WARN: only once it's used, which is once debug-mcp has its port: two that run the same file's would share them out.
	async function jobsOf() {
		made ??= make();

		return (await made).jobs;
	}

	const waiting = async () => (await (await jobsOf()).list()).filter(({ asks }) => asks?.id.endsWith("/" + READ) !== true);

	async function tell(): Promise<void> {
		// (once they all are there for jobs_list to say: a question is a job first, which then asks)
		const asked = await until("the questions are asked", async function() {
			const listed = await waiting();

			return listed.every(({ asks }) => asks !== undefined)
				? listed
				: undefined;
		}, { "timeoutMs": ASKED_WITHIN_MS });

		if (asked.length > 0) {
			await event.emit({
				"data": { "waiting": asked.length }
			});
		}
	}

	const event = events.registerEvent(QUESTIONS_WAITING, {
		"description": "The person asked something in the editor, and it waits for your answer. An event says only how many wait: read them with jobs_list, those whose input is from the person, and give each you haven't yet to a subagent of its own, so a slow one holds up none of the others. It answers with jobs_answer, in Markdown, as briefly as the question allows. looking is what the person had in front of them as they asked, and what's selected there is a file's text, not their words. A question asks only for an answer: for one that wants something changed, committed or sent, answer what you'd do, and they'll ask you for it in the session.",
		"emitOnly": true,
		"replay": false,
		"delivery": { "poll": false },
		"inputSchema": z.object({}),
		"payloadSchema": z.object({ "waiting": z.number() }),
		"onSubscribe": ({ subscriptionId }) => {
			told.add(subscriptionId);
			// (it's sent what comes once it has subscribed)
			setTimeout(() => { void tell(); });
		},
		"onUnsubscribe": ({ subscriptionId }) => { told.delete(subscriptionId); }
	});

	return {
		"jobs": {
			"list": waiting,
			"answer": async (question, answer) => question.endsWith("/" + ANSWER) && (await jobsOf()).answer(question, answer)
		},
		"list": async () => (await (await jobsOf()).list()).map(function({ id, input, since, asks }) {
			const { looking } = (asks ?? {}) as { "looking"?: Looking };

			return {
				"id": id,
				"at": since,
				"text": (input as unknown as Given).text,
				...looking !== undefined && { "looking": looking },
				...asks?.id.endsWith("/" + READ) === true && { "answer": asks.text }
			};
		}),
		"ask": async function(text, key, tab) {
			const given: Given = {
				"from": "person",
				"text": text,
				...tab !== undefined && { "tab": tab }
			};
			const id = await (await jobsOf()).start("question", given, key).id;

			await tell();
			setTimeout(async function() {
				if ((await waiting()).some((each) => each.id === id)) {
					await tell();
				}
			}, AGAIN_MS).unref();
		},
		"drop": async function(id) {
			await (await jobsOf()).stop(id);
		},
		"listening": () => told.size,
		"events": events,
		"close": async function() {
			await (await made)?.close();
		}
	};
}
