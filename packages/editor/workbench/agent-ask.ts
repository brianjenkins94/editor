import type { Hub, RpcClient } from "@brianjenkins94/hub";
import type { Answer, Question } from "@brianjenkins94/util/jobs";
import { createHub, createRpcClient, rpcCallSubject, serve } from "@brianjenkins94/hub";
import { AGENT_ASK } from "@brianjenkins94/observability";
import { isEntry } from "@brianjenkins94/util/env";

const SUBJECT = rpcCallSubject(AGENT_ASK);

async function linked(hub: Hub, wanted: boolean, signal: AbortSignal): Promise<void> {
	signal.throwIfAborted();

	const { promise, resolve, reject } = Promise.withResolvers<void>();
	const look = (): void => {
		if (hub.interested(SUBJECT) === wanted) {
			resolve();
		}
	};

	const unhear = hub.tap(({ type }) => {
		if (type === "topology") {
			look();
		}
	});
	const stopped = (): void => { reject(signal.reason as Error); };

	signal.addEventListener("abort", stopped, { "once": true });
	look();

	try {
		await promise;
	} finally {
		unhear();
		signal.removeEventListener("abort", stopped);
	}
}

// What the person's agent answers (F-229), once there's a debug-mcp to ask it through. One that goes before it answers
// takes the question with it, so the next is asked again.
export async function askAgent(hub: Hub, rpc: RpcClient, question: Question, signal: AbortSignal): Promise<Answer> {
	for (;;) {
		await linked(hub, true, signal);

		const over = new AbortController();
		const until = AbortSignal.any([signal, over.signal]);

		try {
			const answer = await Promise.race([
				rpc.request(AGENT_ASK, question, { "timeoutMs": Infinity, "signal": until }) as Promise<Answer>,
				linked(hub, false, until).then(() => undefined)
			]);

			if (answer !== undefined) {
				return answer;
			}
		} finally {
			over.abort();
		}
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const hub = createHub({ "id": "test" });
	const rpc = createRpcClient(hub);
	const question = { "text": "Is it needed?" };
	const asking = askAgent(hub, rpc, question, new AbortController().signal);
	const taken = Promise.withResolvers<void>();
	const unserve = serve(hub, AGENT_ASK, async function() {
		taken.resolve();

		return Promise.withResolvers<never>().promise;
	});

	await taken.promise;
	unserve();

	const back = Promise.withResolvers<void>();
	const heard: unknown[] = [];

	serve(hub, AGENT_ASK, async function(asked, { signal }) {
		heard.push(asked);

		if (heard.length === 1) {
			return { "answer": "no" };
		}

		signal.addEventListener("abort", () => { back.resolve(); });

		return Promise.withResolvers<never>().promise;
	});
	assert.deepEqual(await asking, { "answer": "no" });

	// it's taken back once it doesn't matter any more
	const stop = new AbortController();
	const stopped = assert.rejects(askAgent(hub, rpc, question, stop.signal), /over/u);

	setTimeout(() => { stop.abort(new Error("over")); }, 20);
	await stopped;
	await back.promise;
	assert.deepEqual(heard, [question, question]);
	rpc.dispose();
}
