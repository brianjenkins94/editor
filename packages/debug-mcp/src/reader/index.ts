import type { IncomingMessage, ServerResponse } from "node:http";
import type { Cost } from "@brianjenkins94/turn-cost";
import type { Rolldown } from "vite";
import type { PersonAsked, PersonAsks } from "../person-asks";
import type { Linked } from "./keywords";
import type { Marked, MarkOptions } from "./marks";
import type { Question } from "./questions";
import type { Topic } from "./topics";
import type { Session, Turn } from "./transcript";
import * as path from "node:path";
import * as url from "node:url";
import { answer, bodyOf, EDITORS, isLocal } from "../sessions";
import { costOf } from "./cost";
import { keywords } from "./keywords";
import { mark } from "./marks";
import { answeredBy, recordQuestions, sortQuestions } from "./questions";
import { timelines } from "./topics";
import { replyOf, sessions } from "./transcript";

const READER_PATH = "/reader/";

// What the page asks for, by path under READER_PATH.
export interface Requests {
	"state": { "takes": MarkOptions; "gives": ReaderState };
	"ask": { "takes": { "text": string; "key": string; "tab"?: string }; "gives": null };
	"drop": { "takes": { "id": string }; "gives": null };
	"answered": { "takes": { "said": string; "questions": string[] }; "gives": number[] };
	"record": { "takes": { "questions": Pick<Question, "feature" | "text">[] }; "gives": null };
}

export interface TurnShown extends Pick<Turn, "at" | "ended" | "said"> {
	// What it was answered with in the end: its last message.
	"answer": string;
	"ms": number;
	"cost": Cost;
}

export interface ReaderState {
	"session": string;
	// What all of it took, and its last turns, the newest last.
	"cost": Cost;
	"turns": TurnShown[];
	"turn": Omit<Turn, "spent">;
	"marked": Marked;
	// What the reply names that has a record, by the record's id.
	"records": Linked["records"];
	"topics": Topic[];
	// How many messages Haiku has still to read for the timeline.
	"reading": number;
	// The reply's asks, by ref, once it's ended and Haiku has sorted them.
	"questions": Record<string, Question>;
	"trouble": string;
	// What you asked it from here, and how many sessions are told as you do.
	"asked": PersonAsked[];
	"listening": number;
}

export interface ReaderOptions {
	"root"?: string;
	"projects"?: string;
}

// (a session of weeks has hundreds, and what's asked about is seldom far back)
const SHOWN = 20;
const SAID_CHARACTERS = 500;

const TYPES = { ".css": "text/css", ".html": "text/html", ".js": "text/javascript" };

// The page's files, by path under READER_PATH, built when it's first opened.
async function buildPage() {
	const { build } = await import("vite");
	// WARN: MCP owns stdout, where Vite would log.
	const result = await build({
		"configFile": false,
		"logLevel": "silent",
		"root": url.fileURLToPath(new URL("page", import.meta.url)),
		"base": READER_PATH,
		"resolve": {
			"dedupe": ["preact", "@awesome.me/webawesome"]
		},
		"build": { "write": false, "target": "esnext" }
	}) as Rolldown.RolldownOutput;

	return new Map(result.output.map((file) => [
		file.fileName,
		file.type === "chunk"
			? file.code
			: file.source
	]));
}

function shownOf({ at, until, said, replied, ended, spent }: Turn): TurnShown {
	return {
		"at": at,
		"ended": ended,
		"said": said.length > SAID_CHARACTERS
			? said.slice(0, SAID_CHARACTERS) + "…"
			: said,
		"answer": replied.at(-1)?.text ?? "",
		"ms": Date.parse(until) - Date.parse(at),
		"cost": costOf([spent])
	};
}

// The session reader: its page, and what only that page may ask, since a transcript holds whatever the agent read.
export function sessionReader(person: () => PersonAsks, { root = process.cwd(), projects }: ReaderOptions = {}) {
	const latest = sessions(root, projects);
	const timelineOf = timelines();
	let page: ReturnType<typeof buildPage> | undefined;
	let linking: { "reply": string; "link": ReturnType<typeof keywords> } | undefined;
	let sorted: { "reply": string; "questions": Record<string, Question>; "trouble": string } | undefined;

	// The records are read again when the reply changes, as it may have changed them.
	function linkerOf(reply: string) {
		if (linking?.reply !== reply) {
			linking = {
				"reply": reply,
				"link": keywords(root)
			};
		}

		return linking.link;
	}

	// Haiku sorts a reply's asks once, when it has ended: a failure isn't asked again until there's another reply.
	function questionsOf({ id, turns }: Session) {
		const turn = turns.at(-1);
		const { at, ended, replied } = turn;
		const reply = id + at + replyOf(turn).length;
		const asks = mark(replied).sentences.filter((sentence) => sentence.role === "ask");

		if (sorted?.reply !== reply) {
			const sorting = { "reply": reply, "questions": {}, "trouble": "" };

			if (!ended || asks.length === 0) {
				return sorting;
			}

			sorted = sorting;
			sortQuestions(root, replyOf(turn), asks.map((ask) => ask.text)).then(function(questions) {
				sorting.questions = Object.fromEntries(asks.map((ask, index) => [ask.ref, questions[index]]));
			}, function(error: unknown) {
				sorting.trouble = (error as Error).message;
			});
		}

		return sorted;
	}

	const requests: { [Name in keyof Requests]: (takes: Requests[Name]["takes"]) => Promise<Requests[Name]["gives"]> } = {
		"state": async function(options) {
			const session = await latest();

			if (session === undefined) {
				throw new Error("Unable to find a Claude Code session in " + root + ".");
			}

			const { topics, reading, trouble } = timelineOf(session);
			const questions = questionsOf(session);
			const { spent, ...turn } = session.turns.at(-1);
			const marked = mark(turn.replied, options);
			const link = await linkerOf(session.id + turn.at + replyOf(turn).length);
			const { tree, records } = link(marked.tree);

			return {
				"session": session.id,
				"cost": costOf(session.turns.map((each) => each.spent)),
				"turns": session.turns.slice(-SHOWN).map(shownOf),
				"turn": turn,
				"marked": { ...marked, "tree": tree },
				"records": records,
				"topics": topics,
				"reading": reading,
				"questions": questions.questions,
				"trouble": questions.trouble === ""
					? trouble
					: questions.trouble,
				"asked": await person().list(),
				"listening": person().listening()
			};
		},
		"ask": async function({ text, key, tab }) {
			await person().ask(text, key, tab);

			return null;
		},
		"drop": async function({ id }) {
			await person().drop(id);

			return null;
		},
		"answered": ({ said, questions }) => answeredBy(said, questions),
		"record": async function({ questions }) {
			await recordQuestions(root, questions);

			return null;
		}
	};

	async function respond(request: IncomingMessage, response: ServerResponse, pathname: string) {
		if (!isLocal(request)) {
			response.writeHead(403).end();
		} else if (pathname === READER_PATH.slice(0, -1)) {
			response.writeHead(302, { "location": READER_PATH }).end();
		} else if (request.method === "POST") {
			const name = pathname.slice(READER_PATH.length);

			if (request.headers.origin !== "http://" + request.headers.host) {
				response.writeHead(403).end();
			} else if (Object.hasOwn(requests, name)) {
				answer(response, 200, await requests[name](await bodyOf(request)));
			} else {
				response.writeHead(404).end();
			}
		} else {
			page ??= buildPage();

			const name = pathname.slice(READER_PATH.length) || "index.html";
			const file = (await page).get(name);

			if (file === undefined) {
				response.writeHead(404).end();
			} else {
				// (the editor shows it in a window of its own, and an isolated page frames only what says it may be: that page
				// can't read this one, being another site's)
				response.writeHead(200, {
					"content-type": TYPES[path.extname(name)] ?? "application/octet-stream",
					"content-security-policy": `frame-ancestors 'self' http://localhost:* http://127.0.0.1:* ${EDITORS.join(" ")}`,
					"cross-origin-embedder-policy": "credentialless",
					"cross-origin-resource-policy": "cross-origin"
				}).end(file);
			}
		}
	}

	return function handle(request: IncomingMessage, response: ServerResponse): boolean {
		const { pathname } = new URL(request.url ?? "/", "http://localhost");

		if (!(pathname + "/").startsWith(READER_PATH)) {
			return false;
		}

		respond(request, response, pathname).catch(function(error: unknown) {
			answer(response, 500, { "message": (error as Error).message });
		});

		return true;
	};
}
