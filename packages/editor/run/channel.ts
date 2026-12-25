import type { Channeled } from "./worker";
import { isEntry } from "@brianjenkins94/util/env";

interface Process {
	"on": (event: string, listener: (...given: any[]) => void) => unknown;
	"emit": (event: string, ...given: unknown[]) => boolean;
	"listenerCount": (event: string) => number;
}

// The channel of a program another forked, on its process, as Node gives it: process.send and disconnect, and message and
// disconnect as they come. It keeps the program going while it's listened to, until either leaves it.
export function channeled(process: Process, say: (message: Channeled) => void, { keep, letGo, ticks }: { "keep": (each: object) => void; "letGo": (each: object) => void; "ticks": () => void }): (message: Channeled) => void {
	const channel = {
		"connected": true,
		// (as JSON, as Node's channel sends it)
		"send": function(message: unknown, ...rest: unknown[]) {
			const sent = rest.find((each) => typeof each === "function") as ((error: Error | null) => void) | undefined;

			if (!channel.connected) {
				throw Object.assign(new Error("Channel closed"), { "code": "ERR_IPC_CHANNEL_CLOSED" });
			}

			say({ "channeled": JSON.parse(JSON.stringify(message)) as unknown });

			if (sent !== undefined) {
				setTimeout(sent, 0, null);
			}

			return true;
		},
		"disconnect": function() {
			if (channel.connected) {
				say({ "unchanneled": true });
				left();
			}
		}
	};

	// (what came before the program listened, until it does)
	const pending: unknown[] = [];

	function deliver() {
		void Promise.resolve().then(function() {
			while (pending.length > 0 && process.listenerCount("message") > 0) {
				process.emit("message", pending.shift());
				ticks();
			}
		});
	}

	function left() {
		channel.connected = false;
		letGo(channel);
		Object.assign(process, { "connected": false });
		void Promise.resolve().then(function() {
			process.emit("disconnect");
			ticks();
		});
	}

	Object.assign(process, channel);
	process.on("newListener", function(event: string) {
		if (event === "message" && channel.connected) {
			keep(channel);
			deliver();
		}
	});
	process.on("removeListener", function(event: string) {
		if (event === "message" && process.listenerCount("message") === 0) {
			letGo(channel);
		}
	});

	return function(message) {
		if ("unchanneled" in message) {
			if (channel.connected) {
				left();
			}

			return;
		}

		pending.push(message.channeled);
		deliver();
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { EventEmitter } = await import("node:events");
	const process = new EventEmitter() as unknown as Process & { "connected": boolean; "send": (message: unknown) => void; "disconnect": () => void };
	const said: Channeled[] = [];
	const kept = new Set<object>();
	const heard = channeled(process, (message) => {
		said.push(message);
	}, {
		"keep": (each) => {
			kept.add(each);
		},
		"letGo": (each) => {
			kept.delete(each);
		},
		"ticks": () => undefined
	});
	const messages: unknown[] = [];

	// What's sent before the program listens waits for it, and listening keeps it going until the channel's left.
	heard({ "channeled": 1 });
	await Promise.resolve();
	assert.equal(kept.size, 0);
	process.on("message", (message) => {
		messages.push(message);
	});
	heard({ "channeled": 2 });
	await new Promise(setImmediate);
	assert.deepEqual(messages, [1, 2]);
	assert.equal(kept.size, 1);
	process.send({ "n": 3, "left": undefined });
	process.disconnect();
	assert.deepEqual(said, [{ "channeled": { "n": 3 } }, { "unchanneled": true }]);
	assert.equal(process.connected, false);
	assert.equal(kept.size, 0);
	assert.throws(() => {
		process.send(4);
	}, { "code": "ERR_IPC_CHANNEL_CLOSED" });
}
