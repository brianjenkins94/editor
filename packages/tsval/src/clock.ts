import type { Intrinsic, Machine } from "./machine";

// The time and the random numbers a program reads are the machine's, so a run started at the same time with the same
// seed runs the same way: `new Date()` and `Date.now()` read its clock, which moves only as a timer fires, and
// `Math.random()` is its seeded generator. A date made from a value is the host's, as any is.

const HostDate = Date;

// The next number in [0, 1) of a seeded generator (mulberry32), and its state after.
export function random(state: number): [number, number] {
	const next = (state + 0x6D2B79F5) >>> 0;
	let mixed = Math.imul(next ^ (next >>> 15), next | 1);

	mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);

	return [((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296, next];
}

export const CLOCK_CALLS = new Map<unknown, Intrinsic>([
	[
		HostDate,
		(machine: Machine) => new HostDate(machine.clock).toString()
	],
	[
		HostDate.now,
		(machine: Machine) => machine.clock
	],
	[
		Math.random,
		(machine: Machine) => machine.random()
	]
]);

export const CLOCK_CONSTRUCTS = new Map<unknown, Intrinsic>([
	[
		HostDate,
		(machine: Machine, _receiver, values) => (values.length === 0
			? new HostDate(machine.clock)
			: Reflect.construct(HostDate, values))
	]
]);
