// What a run cost the page while it ran (workbench/run-cost.ts): its time, the long frames inside it, and the tab's memory.
import * as assert from "node:assert/strict";
import { test } from "node:test";

import { createRunCosts } from "../workbench/run-cost.ts";

test("a run's cost: its time, the part of each long frame inside it, and the tab's peak memory and growth", () => {
	let clock = 1000;
	const costs = createRunCosts(() => clock);

	costs.memory(900);
	costs.started("a");
	costs.longFrame(900, 200);
	clock = 1500;
	costs.longFrame(1400, 80);
	costs.memory(1100);
	costs.memory(1000);
	clock = 2000;

	assert.deepEqual(costs.ended("a"), { "ms": 1000, "longFrames": 2, "longFramesMs": 180, "peakMB": 1100, "grewMB": 200 }, "a frame begun before the run counts only for its part inside it");
	assert.equal(costs.ended("a"), undefined, "ended once");
	assert.deepEqual(costs.gauge(), { "running": 0, "ended": 1, "last.ms": 1000, "last.longFrames": 2, "last.longFramesMs": 180, "last.peakMB": 1100, "last.grewMB": 200 });
});

test("the first memory reading after a run ends is its too: a busy debug worker holds a reading until the run yields", () => {
	let clock = 0;
	const costs = createRunCosts(() => clock);

	costs.memory(400);
	costs.started("busy");
	clock = 16_000;

	const cost = costs.ended("busy");

	assert.deepEqual(cost, { "ms": 16_000, "longFrames": 0, "longFramesMs": 0 }, "no reading came while it ran");
	costs.memory(1200);
	assert.deepEqual(cost, { "ms": 16_000, "longFrames": 0, "longFramesMs": 0, "afterMB": 1200, "grewMB": 800 }, "the run's own cost, filled in");
	costs.memory(500);
	assert.equal(cost.afterMB, 1200, "only the first reading after");
	assert.equal(costs.gauge()["last.afterMB"], 1200);
});

test("runs at once each count what happened while they ran; one with no memory reading says none", () => {
	let clock = 0;
	const costs = createRunCosts(() => clock);

	costs.started("first");
	clock = 100;
	costs.longFrame(50, 60);
	costs.started("second");
	clock = 300;
	costs.longFrame(200, 70);

	assert.deepEqual(costs.gauge(), { "running": 2, "ended": 0 });
	assert.deepEqual(costs.ended("first"), { "ms": 300, "longFrames": 2, "longFramesMs": 130 });
	clock = 400;
	assert.deepEqual(costs.ended("second"), { "ms": 300, "longFrames": 1, "longFramesMs": 70 });
	assert.equal(costs.ended("never"), undefined);
});
