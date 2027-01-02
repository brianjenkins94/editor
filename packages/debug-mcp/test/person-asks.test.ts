// What the person asks their agent from the session window (src/person-asks.ts), from its page to the session that's told.
import type { Requests } from "../src/reader";
import * as assert from "node:assert/strict";
import * as path from "node:path";
import { test } from "node:test";
import { createHub } from "@brianjenkins94/hub";
import * as fs from "@brianjenkins94/util/fs";
import { ok } from "@brianjenkins94/util/mcp/tool";
import { until } from "@brianjenkins94/util/until";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { EventsClientExtension } from "@modelcontextprotocol/client/ext/events";
import { servePageToolSet } from "../../observability/src/page-tools";
import { QUESTIONS_WAITING } from "../src/person-asks";
import { portOf, relay } from "../src/relay";
import { createDebugMcp } from "../src/server";
import { answerAs, linkOver } from "./stand-in-tabs";

process.env["DEBUG_MCP_USAGE_FILE"] = "none";

// A session beside the one that has `port`, subscribed to the questions.
async function subscribed(port: number) {
	const [ours, theirs] = InMemoryTransport.createLinkedPair();
	const events = new EventsClientExtension();
	const client = new Client({ "name": "test", "version": "0.0.0" }, {
		"extensions": [events],
		"versionNegotiation": { "mode": "auto" }
	});
	const ported = portOf(port);
	const relayed = await relay(theirs, ported.connect, () => {});

	await client.connect(ours);

	const waiting = (await events.subscribe({ "name": QUESTIONS_WAITING, "arguments": {} }))[Symbol.asyncIterator]();

	return {
		"told": async () => (await waiting.next()).value.data,
		"call": async (name: string, args = {}) => JSON.parse((await client.callTool({ "name": name, "arguments": args }) as { "content": { "text": string }[] }).content[0].text),
		"owned": ported.owned,
		"close": async function() {
			await client.close();
			await relayed.close();
			await ported.owned()?.close();
		}
	};
}

test("what you ask is told to a subscribed session, with what you were looking at, and each is answered by itself", async () => {
	const debugMcp = createDebugMcp({ "port": 0, "cdp": false });
	const port = await debugMcp.whenListening;
	const own = `http://localhost:${String(port)}`;
	const post = async <Name extends "ask" | "drop">(name: Name, takes: Requests[Name]["takes"], origin = own) => fetch(`${own}/reader/${name}`, {
		"method": "POST",
		"headers": { "origin": origin },
		"body": JSON.stringify(takes)
	});
	const looking = {
		"path": "src/add.ts",
		"line": 2,
		"selected": [
			{ "from": 2, "to": 3, "text": "return one" }
		]
	};
	const hub = createHub({ "id": "editor" });

	answerAs(hub, "t1", { "url": "", "title": "" });
	servePageToolSet(hub, "t1", [
		{
			"name": "editor_state",
			"description": "",
			"inputSchema": { "type": "object" },
			"handler": async () => ok({ "active": looking, "tabs": [] })
		}
	]);

	const socket = await linkOver(port, hub);
	const session = await subscribed(port);

	try {
		// (a page the editor serves frames this one, and isn't it)
		assert.equal((await post("ask", { "text": "Push it", "key": "0" }, "http://localhost:5173")).status, 403);
		assert.deepEqual(await debugMcp.person.list(), []);

		await post("ask", { "text": "What is this for?", "key": "1", "tab": "t1" });
		assert.deepEqual(await session.told(), { "waiting": 1 });
		await post("ask", { "text": "And this?", "key": "2", "tab": "t1" });
		assert.deepEqual(await session.told(), { "waiting": 2 });

		const { jobs } = await session.call("jobs_list");

		assert.deepEqual(jobs.map(({ asks, input }) => [asks.text, input.from, asks.looking]), [
			["What is this for?", "person", looking],
			["And this?", "person", looking]
		]);

		// (the later one first)
		await session.call("jobs_answer", { "question": jobs[1].asks.id, "answer": "It **adds**." });
		await until("its answer", async () => (await debugMcp.person.list())[1].answer, { "timeoutMs": 5000 });
		assert.deepEqual((await debugMcp.person.list()).map(({ answer }) => answer), [undefined, "It **adds**."]);

		await post("drop", { "id": (await debugMcp.person.list())[0].id });
		await until("it's taken back", async () => (await session.call("jobs_list")).jobs.length === 0 || undefined, { "timeoutMs": 5000 });
		assert.equal((await debugMcp.person.list()).length, 1);
	} finally {
		socket.close();
		await session.close();
		await debugMcp.close();
	}
});

test("a session goes on being told once the debug-mcp it was relayed to goes, and of what already waits as it subscribes", async () => {
	const first = createDebugMcp({ "port": 0, "cdp": false });
	const port = await first.whenListening;

	await first.person.ask("Why?", "1");

	const session = await subscribed(port);

	try {
		assert.deepEqual(await session.told(), { "waiting": 1 });
		assert.equal(first.person.listening(), 1);
		await first.close();

		const second = await until("it takes the port", session.owned, { "timeoutMs": 10_000 });

		await until("it's subscribed again", () => second.person.listening() === 1 || undefined, { "timeoutMs": 5000 });
		await second.person.ask("And now?", "2");
		assert.deepEqual(await session.told(), { "waiting": 1 });
	} finally {
		await session.close();
	}
});

test("what's asked, and what it's answered, outlives the debug-mcp it was asked of, and one sent twice is one question", async () => {
	const folder = await fs.mkdtemp(path.join(fs.tmpdir(), "person-asks-"));
	const start = () => createDebugMcp({ "port": 0, "cdp": false, "questionsFile": path.join(folder, "questions.db") });
	const before = start();

	try {
		await before.whenListening;
		await Promise.all([
			before.person.ask("Why?", "1"),
			before.person.ask("Why?", "1")
		]);
		await before.person.ask("How?", "2");

		const [why] = await before.asks.list();

		await before.asks.answer(why.asks.id, { "answer": "Because." });
		await until("its answer", async () => (await before.person.list())[0].answer, { "timeoutMs": 5000 });
		await before.close();

		const after = start();

		try {
			await after.whenListening;
			assert.deepEqual((await after.person.list()).map(({ text, answer }) => [text, answer]), [["Why?", "Because."], ["How?", undefined]]);

			const [how, ...others] = await after.asks.list();

			assert.deepEqual(others, []);
			assert.equal(await after.asks.answer(how.asks.id, { "answer": "Like so." }), true);
			await until("its answer", async () => (await after.person.list())[1].answer, { "timeoutMs": 5000 });
		} finally {
			await after.close();
		}
	} finally {
		await fs.rm(folder, { "recursive": true, "force": true });
	}
});
