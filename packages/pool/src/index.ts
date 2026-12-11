import { isEntry } from "@brianjenkins94/util/env";

// Workers that run as many jobs side by side as the machine has room for (D-40). The pool learns each kind of job's
// pace, its best time per unit of size, and after each round, as many jobs as run at once, it runs one fewer at once if
// they ran slower than that by more than SLOWER, or one more if jobs are waiting and they didn't.

export interface PoolOptions<W> {
	// (a worker, by its number from 1)
	"spawn": (number: number) => W;
	"most"?: number;
}

export interface Pool<W> {
	"run": <T>(kind: string, size: number, job: (worker: W) => Promise<T>) => Promise<T>;
	"limit": () => number;
	"workers": () => W[];
}

// (how much slower than its kind's best a round may run before fewer run at once)
const SLOWER = 1.5;

// (how much a kind's best eases each job, so one from a quiet moment doesn't hold the pool down for good)
const FORGETS = 1.02;

// The most workers the machine has room for: its cores, less two for the page and the rest.
export function roomFor(): number {
	return Math.max(1, (globalThis.navigator?.hardwareConcurrency ?? 1) - 2);
}

export function createPool<W>({ spawn, most = roomFor() }: PoolOptions<W>): Pool<W> {
	const all: W[] = [];
	const idle: W[] = [];
	const waiting: (() => void)[] = [];
	const best = new Map<string, number>();
	let limit = 1;
	let running = 0;
	// (the round so far: each job's time against its kind's best)
	let round: number[] = [];

	function wake(): void {
		while (running < limit && waiting.length > 0) {
			running += 1;
			waiting.shift()();
		}
	}

	async function acquire(): Promise<W> {
		if (running < limit && waiting.length === 0) {
			running += 1;
		} else {
			await new Promise<void>(function(resolve) {
				waiting.push(resolve);
			});
		}

		if (idle.length > 0) {
			return idle.pop();
		}

		const worker = spawn(all.length + 1);

		all.push(worker);

		return worker;
	}

	function paced(kind: string, size: number, ms: number): void {
		const rate = ms / Math.max(1, size);
		const fastest = Math.min((best.get(kind) ?? rate) * FORGETS, rate);

		best.set(kind, fastest);
		round.push(rate / fastest);

		if (round.length < limit) {
			return;
		}

		const slower = round.reduce((sum, each) => sum + each, 0) / round.length;

		round = [];

		if (slower > SLOWER && limit > 1) {
			limit -= 1;
		} else if (slower <= SLOWER && waiting.length > 0 && limit < most) {
			limit += 1;
		}
	}

	return {
		"run": async function(kind, size, job) {
			const worker = await acquire();
			const started = performance.now();

			try {
				return await job(worker);
			} finally {
				paced(kind, size, performance.now() - started);
				running -= 1;
				idle.push(worker);
				wake();
			}
		},
		"limit": () => limit,
		"workers": () => [...all]
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { "setTimeout": sleep } = await import("node:timers/promises");

	// A machine with room for `room` jobs at once: past that, each job runs slower by as much again per job over.
	async function busy(room: number, most: number, jobs: number) {
		const pool = createPool({
			"spawn": (number) => ({ "number": number }),
			"most": most
		});
		let at = 0;
		let widest = 0;
		const done = await Promise.all(Array.from({ "length": jobs }, async (_, index) => pool.run("parse", 10, async function(worker) {
			at += 1;
			widest = Math.max(widest, at);
			await sleep(30 * (1 + Math.max(0, at - room)));
			at -= 1;

			return [index, worker.number];
		})));

		return { "pool": pool, "done": done, "widest": widest };
	}

	// every job runs, on a worker it has to itself, and the pool grows while jobs wait and running more costs nothing
	{
		const { pool, done, widest } = await busy(8, 6, 120);

		assert.deepEqual(done.map(([index]) => index), Array.from({ "length": 120 }, (_, index) => index));
		assert.equal(pool.limit(), 6);
		assert.equal(widest, 6);
		assert.equal(pool.workers().length, 6);
	}

	// where running more at once makes jobs slower, it settles near what the machine has room for
	{
		const { pool } = await busy(3, 12, 240);

		assert.ok(pool.limit() >= 2 && pool.limit() <= 5, `settled at ${String(pool.limit())}, not near 3`);
	}
}
