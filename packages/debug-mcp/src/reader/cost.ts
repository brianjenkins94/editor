import type { Cost, ToolCost } from "@brianjenkins94/turn-cost";
import { createHash } from "node:crypto";
import { isEntry } from "@brianjenkins94/util/env";

// What a stretch of a session took, as it's counted.
export interface Spent {
	"tools": Map<string, ToolSpent>;
	// How long each request took to be answered.
	"answers": number[];
	"written": number;
	"added": number;
	"again": number;
	"failed": number;
	"repeated": number;
	"expired": number;
}

interface ToolSpent { "failed": number; "trips": number[]; "tokens": number; "carried": number }

interface Usage { "input_tokens"?: number; "output_tokens"?: number; "cache_read_input_tokens"?: number; "cache_creation_input_tokens"?: number }

// (a guess, for a call and its answer, which no transcript counts: about four characters to a token)
const CHARACTERS_PER_TOKEN = 4;
// (about what Claude counts a screenshot as)
const IMAGE_TOKENS = 1500;
// (a cache's last piece is often written again, and an answer of a line is no waste)
const EXPIRED_AT = 5000;
const REPEATED_AT = 50;

export function nothingSpent(): Spent {
	return {
		"tools": new Map(),
		"answers": [],
		"written": 0,
		"added": 0,
		"again": 0,
		"failed": 0,
		"repeated": 0,
		"expired": 0
	};
}

function tokensOf(content): number {
	return typeof content === "string"
		? content.length / CHARACTERS_PER_TOKEN
		: (content ?? []).reduce((sum: number, block) => sum + (block.type === "image" ? IMAGE_TOKENS : (block.text ?? "").length / CHARACTERS_PER_TOKEN), 0);
}

function digestOf(value: unknown) {
	return createHash("sha1").update(JSON.stringify(value) ?? "").digest("base64");
}

// Counts a session's lines, in order, each into what's being spent as it comes. A call is counted where it was made, so
// its answer's cost is that turn's, however long it's carried.
export function counter() {
	const calls = new Map<string, { "name": string; "at": number; "asked": string; "tokens": number; "spent": Spent }>();
	// What's in the context until it's compacted: each request, and each answer read again with every request after it.
	let requests = new Map<string, Usage & { "from": number }>();
	let carried: { "tool": ToolSpent; "tokens": number; "from": number }[] = [];
	let answers = new Set<string>();
	let sent = 0;
	let context = 0;
	let given = 0;

	function settle() {
		for (const each of carried) {
			each.tool.carried += each.tokens * (sent - each.from);
			each.from = sent;
		}
	}

	function request(id: string, usage: Usage, at: number, spent: Spent) {
		const known = requests.get(id);
		const read = usage.cache_read_input_tokens ?? 0;
		const added = (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);

		// (what Claude Code says itself, as when a request fails, was never sent)
		if (read + added === 0) {
			return;
		}

		// (one answer is several lines, each with what it's used so far)
		spent.written += (usage.output_tokens ?? 0) - (known?.output_tokens ?? 0);

		if (known !== undefined) {
			spent.answers[spent.answers.length - 1] = at - known.from;
			requests.set(id, { ...usage, "from": known.from });

			return;
		}

		const expired = Math.max(0, context - read);

		if (expired > EXPIRED_AT) {
			spent.expired += expired;
		}

		requests.set(id, { ...usage, "from": given });
		spent.answers.push(at - given);
		spent.added += added;
		spent.again += read;
		context = read + added;
		sent += 1;
	}

	function answered(call: ReturnType<typeof calls.get>, block, at: number) {
		const { name, spent } = call;
		const tool = spent.tools.get(name) ?? {
			"failed": 0,
			"trips": [],
			"tokens": 0,
			"carried": 0
		};
		const tokens = tokensOf(block.content);
		const answer = call.asked + digestOf(block.content);

		spent.tools.set(name, tool);
		tool.trips.push(at - call.at);
		tool.tokens += tokens;
		carried.push({ "tool": tool, "tokens": tokens, "from": sent });

		if (block.is_error === true) {
			tool.failed += 1;
			spent.failed += tokens + call.tokens;
		} else if (answers.has(answer) && tokens > REPEATED_AT) {
			spent.repeated += tokens + call.tokens;
		}

		answers.add(answer);
	}

	return {
		"settle": settle,
		"count": function(line, spent: Spent) {
			const at = Date.parse(line.timestamp);

			if (line.subtype === "compact_boundary") {
				settle();
				requests = new Map();
				carried = [];
				answers = new Set();
				context = 0;
			} else if (line.type === "assistant") {
				if (line.message.usage !== undefined) {
					request(line.message.id, line.message.usage, at, spent);
				}

				for (const block of line.message.content) {
					if (block.type === "tool_use") {
						calls.set(block.id, {
							"name": block.name,
							"at": at,
							"asked": digestOf([block.name, block.input]),
							"tokens": JSON.stringify(block.input).length / CHARACTERS_PER_TOKEN,
							"spent": spent
						});
					}
				}
			} else if (line.type === "user") {
				given = at;

				for (const block of Array.isArray(line.message.content) ? line.message.content : []) {
					const call = calls.get(block.tool_use_id);

					if (block.type === "tool_result" && call !== undefined) {
						calls.delete(block.tool_use_id);
						answered(call, block, at);
					}
				}
			}
		}
	};
}

function middleOf(values: number[]) {
	return values.toSorted((one, other) => one - other)[Math.floor(values.length / 2)] ?? 0;
}

// What stretches of a session took together, as turn-cost shows it.
export function costOf(stretches: Spent[]): Cost {
	const tools = new Map<string, ToolSpent[]>();
	const sum = (key: "added" | "again" | "expired" | "failed" | "repeated" | "written") => Math.round(stretches.reduce((total, stretch) => total + stretch[key], 0));

	for (const stretch of stretches) {
		for (const [name, tool] of stretch.tools) {
			tools.set(name, [...tools.get(name) ?? [], tool]);
		}
	}

	const each = [...tools].map(([name, spent]): ToolCost => ({
		// (a connector's server is named by a whole UUID)
		"name": name.replace(/^mcp__([\da-f]{8}(?=-)|.+?(?=__))\S*?__/u, "$1 "),
		"calls": spent.reduce((total, { trips }) => total + trips.length, 0),
		"failed": spent.reduce((total, { failed }) => total + failed, 0),
		"trip": middleOf(spent.flatMap(({ trips }) => trips)),
		"tokens": Math.round(spent.reduce((total, { tokens }) => total + tokens, 0)),
		"carried": Math.round(spent.reduce((total, { carried }) => total + carried, 0))
	}));

	return {
		"answer": middleOf(stretches.flatMap(({ answers }) => answers)),
		"written": sum("written"),
		"added": sum("added"),
		"again": sum("again"),
		"wasted": [
			{ "why": "Failed calls", "tokens": sum("failed") },
			{ "why": "The same call, answered the same", "tokens": sum("repeated") },
			{ "why": "Context sent again as new, its cache gone", "tokens": sum("expired") }
		].filter(({ tokens }) => tokens > 0),
		"tools": each.toSorted((one, other) => other.carried - one.carried || other.tokens - one.tokens)
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const spent = nothingSpent();
	const later = nothingSpent();
	const { count, settle } = counter();
	const at = (second: number) => new Date(second * 1000).toISOString();
	const asks = (second: number, id: string, usage: Usage, ...content: object[]) => ({
		"type": "assistant",
		"timestamp": at(second),
		"message": { "id": id, "usage": usage, "content": content }
	});
	const answers = (second: number, id: string, text: string, failed = false) => ({
		"type": "user",
		"timestamp": at(second),
		"message": {
			"content": [
				{ "type": "tool_result", "tool_use_id": id, "content": text, "is_error": failed }
			]
		}
	});
	const call = (id: string, name: string) => ({ "type": "tool_use", "id": id, "name": name, "input": { "a": 1 } });
	const long = "x".repeat(400);

	count({ "type": "user", "timestamp": at(0), "message": { "content": "go" } }, spent);
	// (one answer in two lines, the second with all it wrote)
	count(asks(2, "one", { "input_tokens": 10, "cache_creation_input_tokens": 9990, "output_tokens": 5 }), spent);
	count(asks(3, "one", { "input_tokens": 10, "cache_creation_input_tokens": 9990, "output_tokens": 50 }, call("a", "Read")), spent);
	count(answers(4, "a", long), spent);
	count(asks(5, "two", { "cache_read_input_tokens": 10_000, "cache_creation_input_tokens": 100, "output_tokens": 20 }, call("b", "Read")), spent);
	count(answers(8, "b", long), spent);
	count(asks(9, "three", { "cache_read_input_tokens": 10_100, "output_tokens": 20 }, call("c", "mcp__debug-mcp__files_edit")), spent);
	count(answers(10, "c", "no such file", true), spent);
	count(asks(11, "said", { "input_tokens": 0, "output_tokens": 0 }, { "type": "text", "text": "API Error" }), spent);
	// (back after its cache had gone)
	count(asks(5000, "four", { "cache_creation_input_tokens": 10_100, "output_tokens": 1 }), later);
	settle();
	count({ "type": "system", "subtype": "compact_boundary", "timestamp": at(5001) }, later);
	count(asks(5002, "five", { "cache_creation_input_tokens": 500, "output_tokens": 1 }), later);
	settle();

	const cost = costOf([spent]);

	assert.deepEqual(cost, {
		"answer": 1000,
		"written": 90,
		"added": 10_100,
		"again": 20_100,
		"wasted": [
			{ "why": "Failed calls", "tokens": 5 },
			{ "why": "The same call, answered the same", "tokens": 102 }
		],
		"tools": [
			{ "name": "Read", "calls": 2, "failed": 0, "trip": 3000, "tokens": 200, "carried": 500 },
			{ "name": "debug-mcp files_edit", "calls": 1, "failed": 1, "trip": 1000, "tokens": 3, "carried": 3 }
		]
	});
	// Going past its cache's end is waste, and what a compaction leaves out isn't.
	assert.deepEqual(costOf([later]).wasted, [
		{ "why": "Context sent again as new, its cache gone", "tokens": 10_100 }
	]);
	assert.equal(costOf([spent, later]).written, 92);
}
