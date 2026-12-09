import type { Intrinsic, Machine } from "./machine";

// A timer the program sets is the machine's: it fires on the host's timer, as Node's does, and moves the clock to when
// it was due, so the time the program reads is what its timers say passed. The run lasts while one is set, as Node's
// process does.

const { "setTimeout": hostSetTimeout, "clearTimeout": hostClearTimeout, "setInterval": hostSetInterval, "clearInterval": hostClearInterval } = globalThis;

// How the host waits to call `fire`, a delay on, and what cancels it.
export type Wait = (fire: () => void, delay: number) => () => void;

export function later(fire: () => void, delay: number): () => void {
	const handle = hostSetTimeout(fire, delay);

	return function() {
		hostClearTimeout(handle);
	};
}

// The host's next turn, once the jobs queued before it have run: Node's setImmediate, or where there's none, as in a
// browser, a message posted to itself. Not a timer: Node holds one due now back 1 ms, and a browser 4 ms once nested.
function nextTurn(): Wait {
	const { "setImmediate": hostSetImmediate, "clearImmediate": hostClearImmediate } = globalThis;

	if (typeof hostSetImmediate === "function") {
		return function(fire) {
			const handle = hostSetImmediate(fire);

			return function() {
				hostClearImmediate(handle);
			};
		};
	}

	const channel = new MessageChannel();
	const queued: (() => void)[] = [];

	channel.port1.onmessage = function() {
		queued.shift()?.();
	};

	return function(fire) {
		queued.push(fire);
		channel.port2.postMessage(undefined);

		return function() {
			const index = queued.indexOf(fire);

			if (index !== -1) {
				queued.splice(index, 1);
			}
		};
	};
}

export const soon = nextTurn();

// Node's setImmediate, which a browser doesn't have: the host's next turn, so it runs once the program's jobs have.
function immediate(callback: (...values: unknown[]) => unknown, ...values: unknown[]) {
	return soon(function() {
		Reflect.apply(callback, undefined, values);
	}, 0);
}

// The timers to give a program, as its globals: these, as they were when tsval loaded, are the ones it keeps a run going
// on. (a host may put others in their place since, as almostnode puts Node's Timeout objects)
export const timers = {
	"setTimeout": hostSetTimeout,
	"clearTimeout": hostClearTimeout,
	"setInterval": hostSetInterval,
	"clearInterval": hostClearInterval,
	"setImmediate": immediate
};

// Node's Timeout, which setTimeout and setInterval give: one unref'd doesn't keep the run going, as it doesn't keep Node's
// process, and it's its number where one is wanted, as clearTimeout takes it.
class Timeout {
	readonly #machine: Machine;

	readonly #id: number;

	public constructor(machine: Machine, id: number) {
		this.#machine = machine;
		this.#id = id;
	}

	public ref(): this {
		this.#machine.holds(this.#id, true);

		return this;
	}

	public unref(): this {
		this.#machine.holds(this.#id, false);

		return this;
	}

	public hasRef(): boolean {
		return this.#machine.held(this.#id);
	}

	public [Symbol.toPrimitive](): number {
		return this.#id;
	}
}

export const TIMER_CALLS = new Map<unknown, Intrinsic>([
	[
		hostSetTimeout,
		(machine: Machine, _receiver, [callback, delay, ...values]) => new Timeout(machine, machine.timer(callback as (...values: unknown[]) => unknown, Number(delay ?? 0), values))
	],
	[
		hostClearTimeout,
		function(machine: Machine, _receiver, [id]) {
			machine.untimer(Number(id));
		}
	],
	[
		hostSetInterval,
		(machine: Machine, _receiver, [callback, delay, ...values]) => new Timeout(machine, machine.timer(callback as (...values: unknown[]) => unknown, Number(delay ?? 0), values, true))
	],
	[
		hostClearInterval,
		function(machine: Machine, _receiver, [id]) {
			machine.untimer(Number(id));
		}
	],
	[
		immediate,
		(machine: Machine, _receiver, [callback, ...values]) => machine.timer(callback as (...values: unknown[]) => unknown, 0, values, false, soon)
	]
]);
