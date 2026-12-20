// What a thread's code says it's on, a statement by its number, and how long it was on each.
export interface Sampler {
	// (`word[0]` is the statement it's on, and 0 on none: the first after none is said by `begin`)
	"word": Int32Array;
	"begin": (id: number) => void;
	// (it's on none: stopped at a breakpoint, or waiting on the editor)
	"rest": () => void;
	// (the first of as many numbers as are asked for, no one else's)
	"numbers": (count: number) => number;
	// (ms, by a statement's number)
	"took": Float64Array;
	// (once it's reading, or can't: a program that never waits could be done before)
	"up": Promise<void>;
	"stop": () => void;
}

// Where a thread's time goes: its code writes the statement it's on to a word of shared memory, and a worker reads the word
// while the code runs. The code says it's on none in a microtask, which runs as soon as what queued it has returned, and the
// worker sleeps until it says it's on one again. A tab's frames of one origin run on one thread, so they share one sampler,
// their topmost's: a preview's page, and an editor in another's. None where memory can't be shared or a worker can't start.
//
// (a realm runs this from its text, in front of its modules: it uses nothing from outside it)
export function createSampler(): Sampler | undefined {
	// (a statement past these isn't timed: a page's statements are numbered again as it reloads)
	const MOST = 2 ** 22;

	interface Shared { "word": Int32Array; "took": Float64Array; "next": number; "worker": Worker; "up": Promise<void> }

	type Scope = typeof globalThis & { "__sampler"?: Shared };

	function sample(): void {
		globalThis.onmessage = function({ data: { word, took } }: MessageEvent<Shared>) {
			let last = performance.now();
			let busy = last;

			globalThis.postMessage("up");

			while (true) {
				// (at random, and not by waiting: Windows wakes a wait by the clock that fires the page's timers, up to 16 ms late, so
				// it would read every task at the same point)
				const next = last + Math.random() * 0.2;

				while (performance.now() < next) {
					// (a fifth of a millisecond at most)
				}

				const now = performance.now();
				const at = Atomics.load(word, 0);

				if (at !== 0) {
					// (no more than a millisecond: one this thread wasn't given isn't all that statement's)
					took[at] += Math.min(now - last, 1);
					busy = now;
				}

				last = now;

				if (now - busy > 2) {
					Atomics.wait(word, 0, 0);
					last = performance.now();
					busy = last;
				}
			}
		};
	}

	// (a frame of another origin can't be read, and runs on a thread of its own)
	function topmost(): Scope {
		let scope = globalThis as Scope;

		try {
			while (typeof scope.document !== "undefined" && (scope.parent as unknown) !== scope && typeof scope.parent.document !== "undefined") {
				scope = scope.parent as unknown as Scope;
			}
		} catch {
			// (the last that could be)
		}

		return scope;
	}

	// (made of the scope's own: a worker ends with the frame that started it)
	function shared(scope: Scope): Shared {
		const address = scope.URL.createObjectURL(new scope.Blob([`(${sample.toString()})();`], { "type": "text/javascript" }));
		const worker = new scope.Worker(address, { "name": "sampler" });
		const made = {
			"word": new Int32Array(new scope.SharedArrayBuffer(4)),
			"took": new Float64Array(new scope.SharedArrayBuffer(MOST * 8)),
			"next": 1,
			"worker": worker,
			"up": new Promise<void>(function(resolve) {
				worker.addEventListener("message", () => {
					resolve();
				});
				// (one that can't start leaves its thread unprofiled, not failed)
				worker.addEventListener("error", (event) => {
					event.preventDefault();
					resolve();
				});
			})
		};

		made.worker.postMessage({ "word": made.word, "took": made.took });

		return made;
	}

	if (globalThis.crossOriginIsolated !== true || typeof Worker !== "function") {
		return undefined;
	}

	try {
		const scope = topmost();

		scope.__sampler ??= shared(scope);

		const { word, took, up, worker } = scope.__sampler;

		function rest(): void {
			word[0] = 0;
		}

		return {
			"word": word,
			"begin": function(id) {
				word[0] = id;
				Atomics.notify(word, 0);
				queueMicrotask(rest);
			},
			"rest": rest,
			"numbers": function(count) {
				const first = scope.__sampler.next;

				scope.__sampler.next += count;

				return first;
			},
			"took": took,
			"up": up,
			"stop": function() {
				worker.terminate();
				delete scope.__sampler;
			}
		};
	} catch {
		return undefined;
	}
}
