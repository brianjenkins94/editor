import { isEntry } from "@brianjenkins94/util/env";

export interface Envelope {
	"subject": string;
	"data"?: unknown;
	"from"?: string;
}

export interface Transport {
	"send": (message: unknown) => void;
	"listen": (onMessage: (message: unknown) => void) => () => void;
}

export type Handler = (data: unknown, envelope: Envelope) => void;

export interface Hub {
	"id": string;
	"publish": (subject: string, data?: unknown) => void;
	"subscribe": (subject: string, handler: Handler) => () => void;
	"link": (transport: Transport) => () => void;
}

export interface RpcClient {
	"request": (name: string, args?: unknown) => Promise<unknown>;
}

interface Wants {
	"wants": string[];
	"hello": boolean;
}

interface Link {
	"transport": Transport;
	"wants": Set<string>;
	"told"?: string;
}

export function createHub(options: { "id"?: string } = {}): Hub {
	const id = options.id ?? crypto.randomUUID();
	const handlers = new Map<string, Set<Handler>>();
	const links = new Set<Link>();

	function wantedBy(link: Link) {
		const others = [...links].filter((other) => other !== link).flatMap((other) => [...other.wants]);

		return [
			...new Set([
				...handlers.keys(),
				...others
			])
		].sort();
	}

	function announce() {
		for (const link of links) {
			const wants = wantedBy(link);
			const told = JSON.stringify(wants);

			if (told !== link.told) {
				const hello = link.told === undefined;

				link.told = told;
				link.transport.send({ "wants": wants, "hello": hello });
			}
		}
	}

	function route(envelope: Envelope, from?: Link) {
		for (const handler of handlers.get(envelope.subject) ?? []) {
			handler(envelope.data, envelope);
		}

		for (const link of links) {
			if (link !== from && link.wants.has(envelope.subject)) {
				link.transport.send(envelope);
			}
		}
	}

	return {
		"id": id,
		"publish": function(subject, data) {
			route({ "subject": subject, "data": data, "from": id });
		},
		"subscribe": function(subject, handler) {
			handlers.set(subject, (handlers.get(subject) ?? new Set()).add(handler));
			announce();

			return function() {
				handlers.get(subject)?.delete(handler);

				if (handlers.get(subject)?.size === 0) {
					handlers.delete(subject);
				}

				announce();
			};
		},
		"link": function(transport) {
			const link: Link = {
				"transport": transport,
				"wants": new Set()
			};

			links.add(link);

			const stop = transport.listen(function(message) {
				const frame = message as Envelope | Wants;

				if ("wants" in frame) {
					link.wants = new Set(frame.wants);
					link.told = frame.hello ? "" : link.told;
					announce();
				} else {
					route(frame, link);
				}
			});

			announce();

			return function() {
				stop();
				links.delete(link);
				announce();
			};
		}
	};
}

export function windowTransport(target: Window | (() => Window | null | undefined)): Transport {
	const windowOf = typeof target === "function"
		? target
		: () => target;

	return {
		"send": function(message) {
			windowOf()?.postMessage(message, "*");
		},
		"listen": function(onMessage) {
			function heard(event: MessageEvent) {
				if (event.source === windowOf()) {
					onMessage(event.data);
				}
			}

			window.addEventListener("message", heard);

			return function() {
				window.removeEventListener("message", heard);
			};
		}
	};
}

export function pipe(): [Transport, Transport] {
	const listeners = [
		new Set<(message: unknown) => void>(),
		new Set<(message: unknown) => void>()
	];

	function end(mine: number): Transport {
		return {
			"send": function(message) {
				for (const listener of listeners[1 - mine]) {
					listener(message);
				}
			},
			"listen": function(onMessage) {
				listeners[mine].add(onMessage);

				return function() {
					listeners[mine].delete(onMessage);
				};
			}
		};
	}

	return [
		end(0),
		end(1)
	];
}

export function portTransport(target: MessagePort | Worker | typeof globalThis): Transport {
	throw new Error("Not yet implemented.");
}

export function serve(hub: Hub, name: string, handler: (args: unknown) => unknown): () => void {
	throw new Error("Not yet implemented.");
}

export function createRpcClient(hub: Hub): RpcClient {
	throw new Error("Not yet implemented.");
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	function carriedOn(ends: Transport[]) {
		const carried: Envelope[] = [];

		for (const end of ends) {
			end.listen((message) => carried.push(...[message as Envelope].filter((frame) => "subject" in frame)));
		}

		return carried;
	}

	const shell = createHub({ "id": "shell" });
	const app = createHub({ "id": "app" });
	const workbench = createHub({ "id": "workbench" });
	const outer = pipe();
	const inner = pipe();
	const outerCarried = carriedOn(outer);
	const innerCarried = carriedOn(inner);
	const heard: string[] = [];

	shell.link(outer[0]);
	app.publish("theme.colors", "dark");
	assert.deepEqual(outerCarried, []);

	shell.subscribe("theme.colors", (data) => heard.push("shell:" + String(data)));
	app.link(outer[1]);
	app.publish("theme.colors", "light");
	assert.deepEqual(heard, ["shell:light"]);

	app.link(inner[0]);
	workbench.link(inner[1]);
	workbench.subscribe("theme.colorScheme", (data) => heard.push("workbench:" + String(data)));
	shell.subscribe("theme.colorScheme", (data) => heard.push("shell:" + String(data)));
	shell.publish("theme.colorScheme", "dark");
	assert.deepEqual(heard, ["shell:light", "shell:dark", "workbench:dark"]);
	assert.deepEqual(outerCarried.map((envelope) => envelope.from), ["app", "shell"]);
	assert.deepEqual(innerCarried.map((envelope) => envelope.from), ["shell"]);
}
