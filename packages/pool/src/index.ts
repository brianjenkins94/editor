import { isEntry } from "@brianjenkins94/util/env";

// Workers that run as many jobs side by side as the machine has room for (D-40). The pool learns each kind of job's
// pace, its best time per unit of work, and after each round, as many jobs as run at once, it runs one fewer at once if
// they ran slower than that by more than SLOWER, or one more if jobs are waiting and they didn't. A worker that failed
// is retired, and the next job that needs one starts another, numbered past every one before it. A job waits by how much
// it's wanted, asked as each worker comes free, as what's wanted changes while it waits; those wanted alike, in turn.
// How hard a job was is its own to say, once it knows (`did`), in whatever its kind's time goes by: a parse's spans, a
// package's slices. One that doesn't say is as hard as any other of its kind; one answered from a cache did nothing, and
// one that failed isn't counted, as its time says nothing of the rest.

export interface PoolOptions<W> {
	// (a worker, by its number from 1, never one again)
	"spawn": (number: number) => W;
	"most"?: number;
}

export interface Pool<W> {
	"run": <T>(kind: string, job: (worker: W, did: (work: number) => void) => Promise<T>, wanted?: () => number) => Promise<T>;
	"retire": (worker: W) => void;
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
	const waiting: { "start": () => void; "wanted": () => number }[] = [];
	const best = new Map<string, number>();
	const retired = new Set<W>();
	let spawned = 0;
	let limit = 1;
	let running = 0;
	// (the round so far: each job's time against its kind's best)
	let round: number[] = [];

	function wake(): void {
		while (running < limit && waiting.length > 0) {
			running += 1;

			const wanted = waiting.map((job) => job.wanted());

			waiting.splice(wanted.indexOf(Math.max(...wanted)), 1)[0].start();
		}
	}

	async function acquire(wanted: () => number): Promise<W> {
		await new Promise<void>(function(resolve) {
			waiting.push({ "start": resolve, "wanted": wanted });
			// (once all asked for together are waiting)
			queueMicrotask(wake);
		});

		if (idle.length > 0) {
			return idle.pop();
		}

		spawned += 1;

		const worker = spawn(spawned);

		all.push(worker);

		return worker;
	}

	function paced(kind: string, work: number, ms: number): void {
		const rate = ms / work;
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
		"run": async function(kind, job, wanted = () => 0) {
			const worker = await acquire(wanted);
			const started = performance.now();
			let work = 1;

			try {
				return await job(worker, function(its) {
					work = its;
				});
			} catch (error) {
				work = 0;

				throw error;
			} finally {
				running -= 1;

				if (retired.has(worker)) {
					retired.delete(worker);
				} else {
					if (work > 0) {
						paced(kind, work, performance.now() - started);
					}

					idle.push(worker);
				}

				wake();
			}
		},
		"retire": function(worker) {
			if (all.includes(worker)) {
				all.splice(all.indexOf(worker), 1);
				retired.add(worker);
			}

			if (idle.includes(worker)) {
				idle.splice(idle.indexOf(worker), 1);
				retired.delete(worker);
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
		const done = await Promise.all(Array.from({ "length": jobs }, async (_, index) => pool.run("parse", async function(worker) {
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

	// one that did none of its work says nothing of how long the rest should take
	{
		const pool = createPool({
			"spawn": (number) => number,
			"most": 4
		});

		await Promise.all(Array.from({ "length": 60 }, async (_, index) => pool.run("parse", async function(worker, did) {
			if (index % 3 === 0) {
				did(0);
			} else {
				await sleep(20);
			}
		})));
		assert.equal(pool.limit(), 4);
	}

	// jobs that differ in how hard they are, and say so, aren't taken for a busy machine; nor does one that failed at once
	// make the rest look slow
	{
		const pool = createPool({
			"spawn": (number) => number,
			"most": 4
		});

		await assert.rejects(pool.run("parse", () => Promise.reject(new Error("Cancelled."))));
		await Promise.all(Array.from({ "length": 40 }, async (_, index) => pool.run("parse", async function(worker, did) {
			const work = 1 + (index % 4);

			await sleep(20 * work);
			did(work);
		})));
		assert.equal(pool.limit(), 4);
	}

	// what's wanted most goes next, though it came last or came to be wanted as it waited
	{
		const pool = createPool({ "spawn": (number) => number, "most": 1 });
		const ran: string[] = [];
		let shown = "";
		const job = async (name: string, wanted?: () => number) => pool.run("parse", async function() {
			ran.push(name);
			await sleep(1);
			shown = "third";
		}, wanted);

		await Promise.all([
			job("second"),
			job("first", () => 3),
			job("third", () => (shown === "third"
				? 2
				: 0)),
			job("fourth", () => 1)
		]);
		assert.deepEqual(ran, ["first", "third", "fourth", "second"]);
	}

	// a worker that failed is retired, during its job or after it, and the next job starts another
	{
		const pool = createPool({
			"spawn": (number) => ({ "number": number })
		});

		await pool.run("parse", async function(worker) {
			await Promise.resolve();
			pool.retire(worker);
		});

		const second = await pool.run("parse", (worker) => Promise.resolve(worker));

		pool.retire(second);

		assert.equal((await pool.run("parse", (worker) => Promise.resolve(worker))).number, 3);
		assert.equal(pool.workers().length, 1);
	}
}
