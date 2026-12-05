import type { Intrinsic, Machine } from "./machine";

// A timer the program sets is the machine's: it fires on the host's timer, as Node's does, and moves the clock to when
// it was due, so the time the program reads is what its timers say passed. The run lasts while one is set, as Node's
// process does.

const { "setTimeout": hostSetTimeout, "clearTimeout": hostClearTimeout } = globalThis;

export const TIMER_CALLS = new Map<unknown, Intrinsic>([
	[
		hostSetTimeout,
		(machine: Machine, _receiver, [callback, delay, ...values]) => machine.timer(callback as (...values: unknown[]) => unknown, Number(delay ?? 0), values)
	],
	[
		hostClearTimeout,
		function(machine: Machine, _receiver, [id]) {
			machine.untimer(id as number);
		}
	]
]);
