import { isEntry } from "@brianjenkins94/util/env";

export interface Call { "boundary": string; "operation": string; "caller": string; "ms": number; "path"?: string; "bytes": number }

const traces = ((globalThis as Record<symbol, unknown>)[Symbol.for("editor.fs-traces")] ??= new Set()) as Set<(call: Call) => void>;

interface Tally { "calls": number; "ms": number; "bytes": number; "paths": Set<string> }

const MOST_PATHS = 50_000;

const tallies = ((globalThis as Record<symbol, unknown>)[Symbol.for("editor.fs-boundaries")] ??= new Map()) as Map<string, Tally>;

function tallyOf(boundary: string, operation: string, caller: string): Tally {
	const key = `${boundary}.${operation}.${caller}`;
	let tally = tallies.get(key);

	if (tally === undefined) {
		tally = {
			"calls": 0,
			"ms": 0,
			"bytes": 0,
			"paths": new Set()
		};
		tallies.set(key, tally);
	}

	return tally;
}

export function countCall(boundary: string, operation: string, caller: string, ms: number, path?: string, bytes = 0): void {
	const tally = tallyOf(boundary, operation, caller);

	tally.calls += 1;
	tally.ms += ms;
	tally.bytes += bytes;

	if (path !== undefined && tally.paths.size < MOST_PATHS) {
		tally.paths.add(path);
	}

	if (traces.size > 0) {
		const call: Call = {
			"boundary": boundary,
			"operation": operation,
			"caller": caller,
			"ms": ms,
			"path": path,
			"bytes": bytes
		};

		for (const see of traces) {
			see(call);
		}
	}
}

export function traceCalls(see: (call: Call) => void): () => void {
	traces.add(see);

	return () => {
		traces.delete(see);
	};
}

export function timeCall<T>(boundary: string, operation: string, caller: string, path: string | undefined, run: () => T): T {
	const started = performance.now();
	const done = (): void => {
		countCall(boundary, operation, caller, performance.now() - started, path);
	};

	let result: T;

	try {
		result = run();
	} catch (error) {
		done();

		throw error;
	}

	if (result instanceof Promise) {
		return result.finally(done) as T;
	}

	done();

	return result;
}

export function fsGauge(): Record<string, number> {
	const values: Record<string, number> = {};

	for (const [key, tally] of tallies) {
		values[key + ".calls"] = tally.calls;
		values[key + ".ms"] = Math.round(tally.ms);
		values[key + ".paths"] = tally.paths.size;
		values[key + ".bytes"] = tally.bytes;
	}

	return values;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// a call adds to its boundary, operation and caller: calls, time, distinct paths and bytes
	{
		countCall("probe", "stat", "someone", 2, "/workspace/a");
		countCall("probe", "stat", "someone", 3, "/workspace/a");
		countCall("probe", "stat", "someone", 1, "/workspace/b", 10);
		timeCall("probe", "read", "someone", "/workspace/a", () => "sync");
		assert.equal(await timeCall("probe", "read", "someone", "/workspace/c", async () => Promise.resolve("async")), "async");
		assert.throws(() => timeCall("probe", "read", "someone", undefined, function() {
			throw new Error("thrown");
		}), /thrown/u);

		const gauge = fsGauge();

		assert.deepEqual([
			gauge["probe.stat.someone.calls"],
			gauge["probe.stat.someone.ms"],
			gauge["probe.stat.someone.paths"],
			gauge["probe.stat.someone.bytes"]
		], [3, 6, 2, 10]);
		assert.deepEqual([gauge["probe.read.someone.calls"], gauge["probe.read.someone.paths"]], [3, 2], "a thrown call counts too");
	}

	// a trace sees each call while it's open, and none once it's stopped
	{
		const seen = [];
		const stop = traceCalls((call) => seen.push(call));

		countCall("probe", "write", "someone", 1.5, "/workspace/traced", 7);
		stop();
		countCall("probe", "write", "someone", 1, "/workspace/after");

		assert.deepEqual(seen, [
			{
				"boundary": "probe",
				"operation": "write",
				"caller": "someone",
				"ms": 1.5,
				"path": "/workspace/traced",
				"bytes": 7
			}
		]);
	}
}
