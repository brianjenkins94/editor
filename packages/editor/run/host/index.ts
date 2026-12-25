import type { Hosting } from "./frame";
import type { Level } from "./level";
import type { Starting, ToHost, ToPage, Writes } from "./serve";
import { failureText } from "@brianjenkins94/editor-api/failures";
import { editorsName } from "../../shared/coverage";
import { followChanges } from "../../shared/workspace-changes";
import { renew, sharedStores } from "../../npm/stores";
import { level } from "./level";
import { serveRuns } from "./serve";

type Heard = (message: { "said": Extract<ToPage, { "said": unknown }>["said"] } | { "failed": string }) => void;
type Saying = ToHost extends infer Each ? Each extends { "run": number } ? Omit<Each, "run"> : never : never;

// A run as the page has it: what's said to it, and what stops it.
export interface Hosted { "say": (message: Saying) => void; "stop": () => void }

interface Host { "start": (started: Starting, heard: Heard) => Hosted }

// What a program wrote, gathered, for a host in the page, whose runs share its memory: there's only to say what changed.
function gathered(publish: Writes["changed"]): Writes {
	let wrote: Parameters<Writes["changed"]>[0] = [];

	return {
		"changed": function(changes) {
			wrote.push(...changes);
		},
		"tell": function() {
			const told = wrote.filter(({ path }) => path === "/workspace" || path.startsWith("/workspace/"));

			wrote = [];

			if (told.length > 0) {
				publish(told);
			}
		},
		"waits": () => false
	};
}

const PIECE = 16 * 1024 * 1024;

// What's in the workspace's memory, all at one moment, as nothing but this page writes there: up to its last piece that
// holds something, since most of it is empty. (a reader's pin copied with it lapses: ZenFS gives each 10 s)
function memoryOf(buffer: SharedArrayBuffer): Uint8Array<ArrayBuffer> {
	let end = buffer.byteLength;

	for (; end > PIECE; end -= PIECE) {
		if (new BigUint64Array(buffer, end - PIECE, PIECE / BigUint64Array.BYTES_PER_ELEMENT).some((word) => word !== 0n)) {
			break;
		}
	}

	return new Uint8Array(buffer, 0, end).slice();
}

const UP_MS = 20_000;
const TELL_MS = 10;

// The frame, if the browser gave it a process of its own: a page can't reach into one that has.
async function ownProcess(): Promise<HTMLIFrameElement | undefined> {
	const frame = document.createElement("iframe");

	frame.hidden = true;
	frame.name = editorsName();
	frame.src = new URL("./run-host.html", location.href).href;

	const loaded = new Promise(function(resolve) {
		frame.addEventListener("load", resolve, { "once": true });
	});

	document.body.append(frame);
	await loaded;

	let reached = false;

	try {
		reached = frame.contentDocument !== null;
	} catch {
		// (it has)
	}

	if (reached) {
		frame.remove();

		return undefined;
	}

	return frame;
}

// What a host hears from the page and the page from it, with the runs it has.
function hosting(send: (message: ToHost) => void): Host & { "heard": (message: Extract<ToPage, { "run": number }>) => void; "going": () => number; "lost": (why: string) => void } {
	const runs = new Map<number, Heard>();
	let next = 0;
	let ended: string | undefined;

	return {
		"start": function(started, heard) {
			const run = next;

			next += 1;

			if (ended === undefined) {
				runs.set(run, heard);
				send({ "run": run, "start": started });
			} else {
				heard({ "failed": ended });
			}

			return {
				"say": function(message) {
					if (runs.has(run)) {
						send({ ...message, "run": run });
					}
				},
				"stop": function() {
					if (runs.delete(run)) {
						send({ "run": run, "stop": true });
					}
				}
			};
		},
		"heard": function({ run, ...message }) {
			runs.get(run)?.(message);
		},
		"going": () => runs.size,
		"lost": function(why) {
			ended = why;

			for (const [run, heard] of [...runs]) {
				runs.delete(run);
				heard({ "failed": why });
			}
		}
	};
}

// A host in the page, where the browser gives a frame no process of its own.
function inPage(buffer: SharedArrayBuffer, publish: Writes["changed"]): Host {
	const host = hosting(function(message) {
		heard(message as Exclude<ToHost, { "level": unknown }>);
	});
	const heard = serveRuns(buffer, gathered(publish), function(message) {
		host.heard(message as Extract<ToPage, { "run": number }>);
	}, () => undefined);

	return host;
}

async function inFrame(frame: HTMLIFrameElement, buffer: SharedArrayBuffer, lost: () => void): Promise<Host> {
	const { port1, port2 } = new MessageChannel();
	const lock = `editor.run-host.${crypto.randomUUID()}`;
	const up = Promise.withResolvers<void>();
	const waited = setTimeout(function() {
		up.reject(new Error("The frame programs run in didn't start."));
	}, UP_MS);
	let telling: ReturnType<typeof setTimeout> | undefined;
	let copy: Level | undefined;

	function post(message: ToHost, transfer: Transferable[] = []): void {
		port1.postMessage(message, transfer);
	}

	function tell(): void {
		clearTimeout(telling);
		telling = undefined;
		copy.tell();
		waits();
	}

	// (a file that was busy is told, or kept, once it isn't)
	function waits(): void {
		if (copy.waits()) {
			telling ??= setTimeout(tell, TELL_MS);
		}
	}

	// (what the editor changed is there before what's said after it)
	const host = hosting(function(message) {
		tell();
		post(message);
	});

	copy = level(function(message, transfer) {
		post({ "level": message }, transfer);
	}, true, function(path, error) {
		console.error(`[run-host] what a program wrote to ${path} couldn't be kept: ${failureText(error)}`);
	});

	port1.onmessage = function({ data }: MessageEvent) {
		const message = data as ToPage;

		if ("level" in message) {
			copy.heard(message.level);
			waits();
		} else if ("renewed" in message) {
			renew();
		} else if ("up" in message) {
			up.resolve();
		} else {
			host.heard(message);
		}
	};

	const memory = memoryOf(buffer);

	// (while nothing runs, what changes waits for the next run)
	const unfollow = followChanges(function(changes) {
		copy.changed(changes);

		if (host.going() > 0) {
			telling ??= setTimeout(tell, TELL_MS);
		}
	});

	frame.contentWindow.postMessage({ "lock": lock, "memory": memory } satisfies Hosting, location.origin, [port2, memory.buffer]);

	try {
		await up.promise;
	} catch (error) {
		unfollow();
		frame.remove();

		throw error;
	} finally {
		clearTimeout(waited);
	}

	// (granted once the frame's process is gone, which nothing else says)
	void navigator.locks.request(lock, function() {
		clearTimeout(telling);
		unfollow();
		port1.close();
		frame.remove();
		lost();
		host.lost("The process programs run in ended, so this one did too: it may have run out of memory.");
	});

	sharedStores();
	copy.changed([
		{ "path": "/tmp", "type": "added" }
	]);

	return host;
}

let host: Promise<Host> | undefined;

// The run host every run of the page shares, started with the first (D-51), and again after its process ended.
export async function runHost(buffer: SharedArrayBuffer, publish: Writes["changed"]): Promise<Host> {
	host ??= (async function() {
		const frame = await ownProcess();

		return frame === undefined
			? inPage(buffer, publish)
			: inFrame(frame, buffer, function() {
					host = undefined;
				});
	})().catch(function(error: unknown) {
		host = undefined;

		throw error;
	});

	return host;
}
