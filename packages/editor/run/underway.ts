import { isEntry } from "@brianjenkins94/util/env";

const READS = ["arrayBuffer", "blob", "bytes", "formData", "json", "text"] as const;

export interface Underway {
	"fetch": (asked: typeof fetch) => typeof fetch;
	"sockets": (Sockets: typeof WebSocket) => typeof WebSocket;
	// (what's waited on until the last of them ends, or undefined where there's none)
	"ended": () => Promise<void> | undefined;
}

// What a run has going over the network, which it lasts on as Node's process does: a request until it's answered and its
// body read, a socket until it closes.
export function createUnderway(): Underway {
	let going = 0;
	let last: PromiseWithResolvers<void> | undefined;

	function begun(): () => void {
		going += 1;

		return function() {
			going -= 1;

			if (going === 0) {
				last?.resolve();
				last = undefined;
			}
		};
	}

	async function held<T>(answer: Promise<T>): Promise<T> {
		const ended = begun();

		try {
			return await answer;
		} finally {
			ended();
		}
	}

	return {
		"fetch": (asked) => async function(input, init) {
			const response = await held(asked(input, init));

			for (const read of READS) {
				Object.defineProperty(response, read, { "configurable": true, "writable": true, "value": async () => held((Response.prototype[read] as () => Promise<unknown>).call(response)) });
			}

			return response;
		},
		"sockets": (Sockets) => new Proxy(Sockets, {
			"construct": function(target, given: ConstructorParameters<typeof WebSocket>) {
				const socket = Reflect.construct(target, given);

				socket.addEventListener("close", begun(), { "once": true });

				return socket;
			}
		}),
		"ended": function() {
			if (going === 0) {
				return undefined;
			}

			last ??= Promise.withResolvers<void>();

			return last.promise;
		}
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { ended, "fetch": holding, sockets } = createUnderway();
	const { "promise": answered, "resolve": answer } = Promise.withResolvers<Response>();
	const read: string[] = [];

	assert.equal(ended(), undefined);

	// A request nothing awaits is waited for until its body's read, and one that fails no longer is.
	void holding(async () => answered)("https://asked.example").then(async (response) => response.text()).then((text) => read.push(text));

	setTimeout(function() {
		answer(new Response("body"));
	}, 10);

	// (as a run's end is waited for: what an answer has the program ask next is asked a task later at most)
	for (let more = ended(); more !== undefined; more = ended()) {
		await more;
		await new Promise(function(resolve) {
			setTimeout(resolve, 0);
		});
	}

	assert.deepEqual(read, ["body"]);
	await assert.rejects(holding(async () => Promise.reject(new TypeError("fetch failed")))("https://asked.example"), TypeError);
	assert.equal(ended(), undefined);

	// A socket is, until it closes.
	const socket = new (sockets(class extends EventTarget {} as unknown as typeof WebSocket))("wss://live.example");
	const closing = ended();

	socket.dispatchEvent(new Event("close"));
	await closing;
	assert.equal(ended(), undefined);
}
