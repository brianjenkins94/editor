import { isEntry } from "@brianjenkins94/util/env";

interface Waiting { "signal"?: AbortSignal; "ref"?: boolean }

// (Node's own AbortError: its name, its code, and why as its cause)
function aborted(signal: AbortSignal): Error {
	return Object.assign(new Error("The operation was aborted", { "cause": signal.reason }), {
		"name": "AbortError",
		"code": "ABORT_ERR"
	});
}

// A wait that `begin` starts, on the globals as they are when it's called: it ends early, rejecting, where its signal
// aborts, and doesn't keep the process going with `ref` false.
function waited<T>(begin: (done: () => void) => { "timer": unknown; "clear": () => void }, value: T, { signal, ref = true }: Waiting = {}): Promise<T> {
	if (signal?.aborted === true) {
		return Promise.reject(aborted(signal));
	}

	return new Promise(function(resolve, reject) {
		function abort() {
			clear();
			reject(aborted(signal));
		}

		const { timer, clear } = begin(function() {
			signal?.removeEventListener("abort", abort);
			resolve(value);
		});

		if (!ref) {
			(timer as { "unref"?: () => void } | undefined)?.unref?.();
		}

		signal?.addEventListener("abort", abort, { "once": true });
	});
}

function setTimeout<T>(delay?: number, value?: T, options?: Waiting): Promise<T> {
	return waited(function(done) {
		const timer = globalThis.setTimeout(done, delay);

		return {
			"timer": timer,
			"clear": () => {
				globalThis.clearTimeout(timer);
			}
		};
	}, value, options);
}

function setImmediate<T>(value?: T, options?: Waiting): Promise<T> {
	return waited(function(done) {
		const timer = globalThis.setImmediate(done);

		return {
			"timer": timer,
			"clear": () => {
				globalThis.clearImmediate(timer);
			}
		};
	}, value, options);
}

// Each tick yields the value; those that came while nothing asked are given at once.
async function* setInterval<T>(delay?: number, value?: T, { signal, ref = true }: Waiting = {}): AsyncGenerator<T> {
	const stopped = () => signal?.aborted === true;

	if (stopped()) {
		throw aborted(signal);
	}

	let ticked = 0;
	let wake: (() => void) | undefined;
	const timer = globalThis.setInterval(function() {
		ticked += 1;
		wake?.();
	}, delay);
	const abort = () => {
		wake?.();
	};

	if (!ref) {
		(timer as { "unref"?: () => void }).unref?.();
	}

	signal?.addEventListener("abort", abort, { "once": true });

	try {
		for (;;) {
			if (stopped()) {
				throw aborted(signal);
			}

			if (ticked === 0) {
				const next = Promise.withResolvers<void>();

				wake = next.resolve;
				await next.promise;
			} else {
				ticked -= 1;
				yield value;
			}
		}
	} finally {
		globalThis.clearInterval(timer);
		signal?.removeEventListener("abort", abort);
	}
}

export const timersPromises = {
	"setTimeout": setTimeout,
	"setImmediate": setImmediate,
	"setInterval": setInterval,
	"scheduler": {
		"wait": (delay: number, options?: Waiting): Promise<void> => setTimeout(delay, undefined, options),
		"yield": (): Promise<void> => setImmediate()
	}
};

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const node = await import("node:timers/promises");

	// Each wait gives its value, or rejects as Node's does when its signal aborts, before it starts or as it waits, and an
	// interval gives a value a tick until it's left.
	async function said(waits: Pick<typeof node, "setImmediate" | "setInterval" | "setTimeout">): Promise<unknown[]> {
		const seen: unknown[] = [await waits.setTimeout(1, "a"), await waits.setImmediate("b")];
		const later = new AbortController();

		globalThis.setTimeout(() => {
			later.abort("why");
		}, 5);

		for await (const each of waits.setInterval(1, "c")) {
			if (seen.push(each) === 4) {
				break;
			}
		}

		for (const waiting of [
			() => waits.setTimeout(60_000, "never", { "signal": later.signal }),
			() => waits.setTimeout(1, "never", { "signal": AbortSignal.abort("why") }),
			() => waits.setInterval(60_000, "never", { "signal": later.signal }).next()
		]) {
			seen.push(await (waiting() as Promise<unknown>).catch((error: unknown) => {
				const { name, code, message, cause } = error as NodeJS.ErrnoException;

				return [name, code, message, cause];
			}));
		}

		return seen;
	}

	assert.deepEqual(await said(timersPromises as never), await said(node));
}
