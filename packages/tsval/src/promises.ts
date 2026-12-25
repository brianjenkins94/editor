import type { Intrinsic, Machine } from "./machine";
import { Rewind } from "./bindings";
import { OWN } from "./purity";

// A promise the program makes is the host's, so a package's promises and the program's pass the same `instanceof`, and
// native code awaiting one works. Its state is kept here too, and what reacts to it (`then`, `await`, a thenable it
// adopts) is a job in the machine's queue, in the order ECMAScript gives them (PerformPromiseThen,
// NewPromiseReactionJob, NewPromiseResolveThenableJob). So the order of a program's async work is the machine's.
// A promise the machine didn't make, a package's, is the host's to settle: it's kept too, as the program reacts to it,
// and what reacts to it is a job once the host has settled it.

const HostPromise = Promise;
const { "then": hostThen, "catch": hostCatch, "finally": hostFinally } = HostPromise.prototype;
const { "resolve": hostResolve, "reject": hostReject, "withResolvers": hostWithResolvers, "all": hostAll, "race": hostRace } = HostPromise;

export interface Capability { "promise": Promise<unknown>; "resolve": (value: unknown) => void; "reject": (reason: unknown) => void }

type Handler = (value: unknown) => unknown;

// What reacts to a promise: its handlers, and the promise `then` gave, settled with what the handler returns.
// (`context` is what the host kept for it as the program reacted: AsyncLocalStorage's stores, D-23)
interface Reaction { "fulfilled"?: Handler; "rejected"?: Handler; "derived"?: Capability; "context"?: unknown }

interface Kept {
	"machine": Machine;
	"state": "pending" | "fulfilled" | "rejected";
	"value": unknown;
	"reactions": Reaction[];
	// (the host promise's own, so what reads it natively sees it settle)
	"host": Omit<Capability, "promise">;
	// (whether each pair of its resolving functions has been called, kept here so a fork keeps it)
	"resolutions": { "resolved": boolean }[];
	// (whether the program reacts to it: until it does, a rejection is reported unhandled by the host, as Node's is)
	"handled"?: true;
}

const KEPT = new WeakMap<Promise<unknown>, Kept>();

// What the host settled each of its promises to, once it has, and when, on the run's clock. A step back doesn't undo
// it, as the host won't settle it twice, and the clock reads the same after it again.
const HOST_SETTLED = new WeakMap<Promise<unknown>, { "state": "fulfilled" | "rejected"; "value": unknown; "at": number }>();

// A promise of the host's settles for the program: the run's clock moves to when it did, if it's behind (D-26).
function settleHosts(kept: Kept, settled: { "state": "fulfilled" | "rejected"; "value": unknown; "at": number }): void {
	kept.machine.clock = Math.max(kept.machine.clock, settled.at);
	settle(kept, settled.state, settled.value);
}

export function capability(machine: Machine): Capability {
	const { promise, resolve, reject } = HostPromise.withResolvers<unknown>();
	const kept: Kept = {
		"machine": machine,
		"state": "pending",
		"value": undefined,
		"reactions": [],
		"host": { "resolve": resolve, "reject": reject },
		"resolutions": []
	};

	KEPT.set(promise, kept);
	machine.unsettled.add(kept);

	const functions = resolving(kept, promise);

	OWN.add(functions.resolve);
	OWN.add(functions.reject);

	return {
		"promise": promise,
		...functions
	};
}

// A promise's resolving functions (CreateResolvingFunctions): the first call of either settles it, or has it follow a
// thenable, from a job of its own.
function resolving(kept: Kept, promise: Promise<unknown>): Omit<Capability, "promise"> {
	const resolution = { "resolved": false };

	kept.resolutions.push(resolution);

	return {
		"resolve": function(value) {
			if (resolution.resolved) {
				return;
			}

			resolution.resolved = true;

			if (value === promise) {
				settle(kept, "rejected", new TypeError("Chaining cycle detected for promise #<Promise>"));

				return;
			}

			if ((typeof value !== "object" || value === null) && typeof value !== "function") {
				settle(kept, "fulfilled", value);

				return;
			}

			let then: unknown;

			try {
				({ then } = value as { "then"?: unknown });
			} catch (error) {
				settle(kept, "rejected", error);

				return;
			}

			if (typeof then !== "function") {
				settle(kept, "fulfilled", value);

				return;
			}

			kept.machine.queue(following, kept, promise, then as Handler, value);
		},
		"reject": function(reason) {
			if (!resolution.resolved) {
				resolution.resolved = true;
				settle(kept, "rejected", reason);
			}
		}
	};
}

// A promise resolved with a thenable follows it (NewPromiseResolveThenableJob).
function following(kept: Kept, promise: Promise<unknown>, then: Handler, value: unknown): void {
	const follow = resolving(kept, promise);

	try {
		if (PROMISE_CALLS.get(then) === thenCall && value instanceof HostPromise) {
			perform(kept.machine, value, { "fulfilled": follow.resolve, "rejected": follow.reject });
		} else {
			Reflect.apply(then, value, [follow.resolve, follow.reject]);
		}
	} catch (error) {
		if (error instanceof Rewind) {
			throw error;
		}

		follow.reject(error);
	}
}

function settle(kept: Kept, state: "fulfilled" | "rejected", value: unknown): void {
	kept.machine.unsettled.delete(kept);
	kept.state = state;
	kept.value = value;

	if (state === "fulfilled") {
		kept.host.resolve(value);
	} else {
		kept.host.reject(value);
	}

	for (const reaction of kept.reactions) {
		react(kept.machine, reaction, state, value);
	}

	kept.reactions = [];
}

function react(machine: Machine, reaction: Reaction, state: "fulfilled" | "rejected", value: unknown): void {
	machine.queue(reacting, machine, reaction, state, value);
}

// (NewPromiseReactionJob)
function reacting(machine: Machine, reaction: Reaction, state: "fulfilled" | "rejected", value: unknown): void {
	const handler = reaction[state];

	if (handler === undefined) {
		if (state === "fulfilled") {
			reaction.derived?.resolve(value);
		} else {
			reaction.derived?.reject(value);
		}

		return;
	}

	let result: unknown;

	try {
		result = machine.within(reaction.context, () => handler(value));
	} catch (error) {
		if (error instanceof Rewind) {
			throw error;
		}

		reaction.derived?.reject(error);

		return;
	}

	reaction.derived?.resolve(result);
}

// A promise of the host's, kept by the machine once the program reacts to it, until the host settles it. (one the
// machine kept from before a step back past where it began isn't the machine's)
function adopted(machine: Machine, promise: Promise<unknown>): Kept {
	const known = machine.adopted.get(promise) as Kept | undefined;

	if (known !== undefined) {
		return known;
	}

	const kept: Kept = {
		"machine": machine,
		"state": "pending",
		"value": undefined,
		"reactions": [],
		"host": {
			"resolve": () => undefined,
			"reject": () => undefined
		},
		"resolutions": []
	};
	const settled = HOST_SETTLED.get(promise);

	if (settled !== undefined) {
		settleHosts(kept, settled);

		return kept;
	}

	machine.adopted.set(promise, kept);

	function settles(state: "fulfilled" | "rejected") {
		return function(value: unknown) {
			const now = {
				"state": state,
				"value": value,
				"at": machine.hostTime()
			};

			HOST_SETTLED.set(promise, now);

			if (machine.adopted.get(promise) === kept) {
				machine.adopted.delete(promise);
				settleHosts(kept, now);
			}
		};
	}

	void Reflect.apply(hostThen, promise, [
		settles("fulfilled"),
		settles("rejected")
	]);

	return kept;
}

// After a step back, each promise of the host's the program reacts to that the host has settled since is settled again.
export function resettle(machine: Machine): void {
	for (const [promise, kept] of machine.adopted as Map<Promise<unknown>, Kept>) {
		const settled = HOST_SETTLED.get(promise);

		if (settled !== undefined) {
			machine.adopted.delete(promise);
			settleHosts(kept, settled);
		}
	}
}

// What reacts to a promise (PerformPromiseThen): a job once it settles. A package's promise settles on the host's
// time, and its job is queued then.
export function perform(machine: Machine, promise: Promise<unknown>, reaction: Reaction): void {
	reaction.context = machine.context?.capture();

	const kept = KEPT.get(promise) ?? adopted(machine, promise);

	// (the program's handlers are the machine's, so the host sees none: one of its own keeps a rejection the program
	// handles from being reported as unhandled)
	if (kept.handled !== true && KEPT.has(promise)) {
		kept.handled = true;
		void Reflect.apply(hostCatch, promise, [
			() => undefined
		]);
	}

	if (kept.state === "pending") {
		kept.reactions.push(reaction);
	} else {
		react(machine, reaction, kept.state, kept.value);
	}
}

// A value as a promise (PromiseResolve): a promise as it is, anything else one resolved to it.
export function promiseResolve(machine: Machine, value: unknown): Promise<unknown> {
	if (value instanceof HostPromise && value.constructor === HostPromise) {
		return value;
	}

	const { promise, resolve } = capability(machine);

	resolve(value);

	return promise;
}

function then(machine: Machine, promise: Promise<unknown>, fulfilled: unknown, rejected: unknown): Promise<unknown> {
	const derived = capability(machine);

	perform(machine, promise, {
		"fulfilled": typeof fulfilled === "function"
			? fulfilled as Handler
			: undefined,
		"rejected": typeof rejected === "function"
			? rejected as Handler
			: undefined,
		"derived": derived
	});

	return derived.promise;
}

// A method of a promise called on something that isn't one is the host's to refuse.
function method(intrinsic: (machine: Machine, promise: Promise<unknown>, values: unknown[]) => unknown, host: unknown): Intrinsic {
	return function(machine, receiver, values) {
		return receiver instanceof HostPromise
			? intrinsic(machine, receiver, values)
			: Reflect.apply(host as (...values: unknown[]) => unknown, receiver, values);
	};
}

// Each of a list's values as a promise, with `fulfilled` called with its index and value and the first rejection
// rejecting `capability`; `done` once all have, or at once for none.
function each(machine: Machine, iterable: Iterable<unknown>, { reject }: Capability, fulfilled: (index: number, value: unknown) => void, done: () => void): void {
	let remaining = 1;

	[...iterable].forEach(function(value, at) {
		remaining += 1;
		perform(machine, promiseResolve(machine, value), {
			"fulfilled": function(settled) {
				fulfilled(at, settled);
				remaining -= 1;

				if (remaining === 0) {
					done();
				}
			},
			"rejected": reject
		});
	});

	remaining -= 1;

	if (remaining === 0) {
		done();
	}
}

const thenCall = method((machine, promise, [fulfilled, rejected]) => then(machine, promise, fulfilled, rejected), hostThen);

// (`Promise.any` and `Promise.allSettled` are the host's still: what they make is the host's to settle, as a package's)
export const PROMISE_CALLS = new Map<unknown, Intrinsic>([
	[
		hostThen,
		thenCall
	],
	[
		hostCatch,
		method((machine, promise, [rejected]) => then(machine, promise, undefined, rejected), hostCatch)
	],
	[
		hostFinally,
		method(function(machine, promise, [onFinally]) {
			if (typeof onFinally !== "function") {
				return then(machine, promise, onFinally, onFinally);
			}

			return then(machine, promise, function(value: unknown) {
				return then(machine, promiseResolve(machine, Reflect.apply(onFinally, undefined, [])), () => value, undefined);
			}, function(reason: unknown) {
				return then(machine, promiseResolve(machine, Reflect.apply(onFinally, undefined, [])), function() {
					throw reason;
				}, undefined);
			});
		}, hostFinally)
	],
	[
		hostResolve,
		(machine, _receiver, [value]) => promiseResolve(machine, value)
	],
	[
		hostReject,
		function(machine, _receiver, [reason]) {
			const { promise, reject } = capability(machine);

			reject(reason);

			return promise;
		}
	],
	[
		hostWithResolvers,
		(machine) => capability(machine)
	],
	[
		hostAll,
		function(machine, _receiver, [iterable]) {
			const all = capability(machine);
			const values: unknown[] = [];

			each(machine, iterable as Iterable<unknown>, all, function(index, value) {
				values[index] = value;
			}, function() {
				all.resolve(values);
			});

			return all.promise;
		}
	],
	[
		hostRace,
		function(machine, _receiver, [iterable]) {
			const race = capability(machine);

			for (const value of iterable as Iterable<unknown>) {
				perform(machine, promiseResolve(machine, value), { "fulfilled": race.resolve, "rejected": race.reject });
			}

			return race.promise;
		}
	]
]);

export const PROMISE_CONSTRUCTS = new Map<unknown, Intrinsic>([
	[
		HostPromise,
		function(machine, _receiver, [executor]) {
			// (the host's, which refuses it as it would)
			if (typeof executor !== "function") {
				return Reflect.construct(HostPromise, [executor]);
			}

			const { promise, resolve, reject } = capability(machine);

			try {
				Reflect.apply(executor, undefined, [resolve, reject]);
			} catch (error) {
				reject(error);
			}

			return promise;
		}
	]
]);
