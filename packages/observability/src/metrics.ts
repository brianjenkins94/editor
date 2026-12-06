/**
 * The metrics plane: numbers sampled on an interval, beside the logs (`$sys.log`) and the architecture (`$sys.arch`).
 *
 * A context registers named gauges — a function read at each sample — and its reporter publishes what they read on
 * `$sys.metrics.<source>` (`reportMetrics`). Anything on the tree subscribes: a monitor, debug-mcp, a debug adapter's
 * `getPerformance`. A gauge reads one number, or a group (`{ total, workbench, … }`, published as `name.key`), or
 * nothing this time (undefined: not measured yet, or not measurable here).
 *
 * Gauges that come with it: `longFrameGauge` (the share of each interval a window spent in long animation frames),
 * `frameRateGauge` (the frames it drew), `memoryGauge` (memory by realm, from the slow
 * `measureUserAgentSpecificMemory`, refreshed in the background) and `heapGauge` (this realm's heap, where Chromium says),
 * `durationGauge` (how long something took, each time it ran) and `meteredDataChannel` (what a hub's data channel carried).
 */
import type { Hub, Transport } from "@brianjenkins94/hub";
import { dataChannelTransport } from "@brianjenkins94/hub";
import { isEntry } from "@brianjenkins94/util/env";

export const METRICS_SUBJECT = "$sys.metrics";

/** One context's reading: each gauge's value at `t` (a group gauge's values as `name.key`). */
export interface MetricsSample { "source": string; "t": number; "values": Record<string, number> }

/** Read at each sample: a number, a group of them, or undefined for no reading this time. */
export type Gauge = () => number | Record<string, number> | undefined;

export interface MetricsReporter {
	/** Add a gauge; returns its removal. */
	"gauge": (name: string, read: Gauge) => () => void;
	/** Read every gauge now (what the next publish would carry). */
	"sample": () => MetricsSample;
	"dispose": () => void;
}

/** Sample this context's gauges every `intervalMs` and publish each reading on `$sys.metrics.<source>`. A gauge that
 *  throws is left out of that reading: telemetry never breaks the context it observes. An empty reading isn't published. */
export function reportMetrics(hub: Hub, { source = hub.id, intervalMs = 1000 }: { "source"?: string; "intervalMs"?: number } = {}): MetricsReporter {
	const gauges = new Map<string, Gauge>();

	const sample = (): MetricsSample => {
		const values: Record<string, number> = {};

		for (const [name, read] of gauges) {
			try {
				const value = read();

				if (typeof value === "number") {
					values[name] = value;
				} else if (value !== undefined) {
					for (const [key, inner] of Object.entries(value)) {
						values[name + "." + key] = inner;
					}
				}
			} catch { /* left out of this reading */ }
		}

		return {
			"source": source,
			"t": Date.now(),
			"values": values
		};
	};

	// A reading with nothing in it (no gauges, or none with a reading — a span metric with no spans this window) isn't sent.
	const timer = setInterval(() => {
		const reading = sample();

		if (Object.keys(reading.values).length > 0) {
			hub.publish(METRICS_SUBJECT + "." + source, reading);
		}
	}, intervalMs);

	return {
		"gauge": (name, read) => {
			gauges.set(name, read);

			return () => { gauges.delete(name); };
		},
		"sample": sample,
		"dispose": () => { clearInterval(timer); }
	};
}

/**
 * The share (%) of the time since the last read that this window spent in long animation frames — frames over 50 ms,
 * the ones a user feels. Chromium only (undefined elsewhere). It's a floor, not the whole main-thread load: shorter
 * frames aren't reported to anyone.
 */
export function longFrameGauge(win: { "PerformanceObserver"?: typeof PerformanceObserver; "performance": Performance } = globalThis): Gauge {
	const Observer = win.PerformanceObserver;

	if (Observer?.supportedEntryTypes.includes("long-animation-frame") !== true) {
		return () => undefined;
	}

	let busy = 0;
	let since = win.performance.now();

	new Observer((list) => {
		for (const entry of list.getEntries()) {
			busy += entry.duration;
		}
	}).observe({ "type": "long-animation-frame" });

	return () => {
		const now = win.performance.now();
		const share = now > since
			? Math.min(100, (busy / (now - since)) * 100)
			: 0;

		busy = 0;
		since = now;

		return share;
	};
}

/** What `performance.measureUserAgentSpecificMemory` resolves with: the agent's bytes, and each realm's share. */
export interface MemoryMeasurement { "bytes": number; "breakdown": { "bytes": number; "attribution": { "url"?: string; "scope"?: string }[] }[] }

/**
 * Memory (MB) for this page's whole agent — every frame and worker it runs — as `total` plus one entry per realm, named by
 * `name(url, scope)` (realms that share a name add up). It's `performance.measureUserAgentSpecificMemory`, which needs
 * cross-origin isolation and resolves only at the next garbage collection — up to ~20 s — so it's refreshed in the
 * background, `everyMs` after each measurement lands, and each read reports the latest. Undefined until the first
 * measurement, or where it isn't supported. `measured`: each measurement as it lands, whole (each realm's URL and scope).
 */
export function memoryGauge({ everyMs = 20000, name = (url: string) => url, measured }: { "everyMs"?: number; "name"?: (url: string, scope: string) => string; "measured"?: (measurement: MemoryMeasurement) => void } = {}): Gauge {
	const measure = (performance as Performance & { "measureUserAgentSpecificMemory"?: () => Promise<MemoryMeasurement> }).measureUserAgentSpecificMemory?.bind(performance);
	let latest: Record<string, number> | undefined;

	if (measure === undefined || (globalThis as { "crossOriginIsolated"?: boolean }).crossOriginIsolated !== true) {
		return () => undefined;
	}

	const refresh = (): void => {
		measure().then((result) => {
			measured?.(result);

			const byName: Record<string, number> = { "total": result.bytes / 1048576 };

			for (const entry of result.breakdown) {
				const where = entry.attribution[0];
				const key = where === undefined
					? "unattributed"
					: name(where.url ?? "", where.scope ?? "");

				byName[key] = (byName[key] ?? 0) + entry.bytes / 1048576;
			}

			latest = byName;
		}, () => { /* a measurement can be refused (a frame navigating): keep the last */ }).finally(() => { setTimeout(refresh, everyMs); });
	};

	refresh();

	return () => latest;
}

/** Frames this window drew per second since the last reading (requestAnimationFrame callbacks). */
export function frameRateGauge(): Gauge {
	let frames = 0;
	let since = performance.now();
	const count = (): void => {
		frames += 1;
		requestAnimationFrame(count);
	};

	requestAnimationFrame(count);

	return () => {
		const now = performance.now();
		const fps = (frames * 1000) / (now - since);

		frames = 0;
		since = now;

		return fps;
	};
}

/** This window's JavaScript heap (MB): Chromium's `performance.memory`, at no cost — none elsewhere, nor in a worker
 *  (memoryGauge measures every realm, where the page is cross-origin isolated). */
export function heapGauge(): Gauge {
	return () => {
		const { memory } = performance as Performance & { "memory"?: { "usedJSHeapSize": number } };

		return memory === undefined
			? undefined
			: memory.usedJSHeapSize / 1048576;
	};
}

/** How long something took (ms), `record`ed each time it runs — read as the `mean` and `max` since the last reading, or
 *  nothing when it didn't run. */
export function durationGauge(): { "record": (ms: number) => void; "gauge": Gauge } {
	let total = 0;
	let count = 0;
	let max = 0;

	return {
		"record": (ms) => {
			total += ms;
			count += 1;
			max = Math.max(max, ms);
		},
		"gauge": () => {
			if (count === 0) {
				return undefined;
			}

			const reading = { "mean": total / count, "max": max };

			total = 0;
			count = 0;
			max = 0;

			return reading;
		}
	};
}

/** The hub transport over `channel` (dataChannelTransport), metered: `gauge` reads the KB/s it sent and received since
 *  the last reading — `in` and `out`, what it actually carried (the hub's frames, already serialized: nothing is
 *  serialized again to weigh them). It meters the transport, not the channel — the channel's own `send` is left alone,
 *  so observability's data channel probe still sees it. */
export function meteredDataChannel(channel: RTCDataChannel): { "transport": Transport; "gauge": Gauge } {
	const inner = dataChannelTransport(channel);
	let sent = 0;
	let received = 0;
	let since = performance.now();

	channel.addEventListener("message", (event) => {
		received += typeof event.data === "string"
			? event.data.length
			: (event.data as { "byteLength"?: number }).byteLength ?? 0;
	});

	return {
		"transport": {
			...inner,
			// What one frame added to the backlog is its weight: queued (or held until the channel opens) synchronously.
			"send": (message) => {
				const before = inner.backlog();

				inner.send(message);
				sent += inner.backlog() - before;
			}
		},
		"gauge": () => {
			const now = performance.now();
			// (at least a millisecond: two readings in the same one — a clock that repeats, as a debug run's or a browser's
			// coarsened one can — would divide by zero)
			const seconds = Math.max(now - since, 1) / 1000;
			const rates = { "in": received / 1024 / seconds, "out": sent / 1024 / seconds };

			sent = 0;
			received = 0;
			since = now;

			return rates;
		}
	};
}

/** A series over a window, summarized: `source:gauge`, its latest reading (and how long ago), its range and mean, and —
 *  when asked — the readings themselves, thinned to at most that many (`[msAgo, value]`, oldest first). */
export interface SeriesSummary {
	"series": string;
	"latest": number;
	"agoMs": number;
	"min": number;
	"max": number;
	"mean": number;
	"samples": number;
	"points"?: [number, number][];
}

/** A few minutes of every source's samples, oldest first — what a monitor or an agent reads back. */
export class MetricsHistory {
	readonly #bySource = new Map<string, MetricsSample[]>();
	readonly #keep: number;

	/** `keep`: samples per source (five minutes at one a second). */
	constructor(keep = 300) {
		this.#keep = keep;
	}

	/** File a sample as it arrives off `$sys.metrics.>` (anything that isn't one is ignored). */
	add(data: unknown): void {
		const sample = data as MetricsSample | null;

		if (typeof sample?.source !== "string" || typeof sample.t !== "number" || typeof sample.values !== "object") {
			return;
		}

		const kept = this.#bySource.get(sample.source) ?? [];

		kept.push(sample);

		if (kept.length > this.#keep) {
			kept.shift();
		}

		this.#bySource.set(sample.source, kept);
	}

	/** Every source's samples, only those after `since` when it's given. */
	read(since?: number): Record<string, MetricsSample[]> {
		const out: Record<string, MetricsSample[]> = {};

		for (const [source, kept] of this.#bySource) {
			out[source] = since === undefined
				? kept
				: kept.filter((sample) => sample.t > since);
		}

		return out;
	}

	/** Each series (`source:gauge`) with a reading in the last `sinceMs`, summarized — narrowed to one `source`, and to
	 *  series whose name contains `match` (case-insensitive). Sorted by name. */
	summarize({ source, match, sinceMs = 60000, points = 0, now = Date.now() }: { "source"?: string; "match"?: string; "sinceMs"?: number; "points"?: number; "now"?: number } = {}): SeriesSummary[] {
		const series = new Map<string, [number, number][]>();
		const needle = match?.toLowerCase();

		for (const [from, kept] of this.#bySource) {
			if (source !== undefined && from !== source) {
				continue;
			}

			for (const sample of kept) {
				if (sample.t < now - sinceMs) {
					continue;
				}

				for (const [name, value] of Object.entries(sample.values)) {
					const key = from + ":" + name;

					if (needle === undefined || key.toLowerCase().includes(needle)) {
						const list = series.get(key) ?? [];

						list.push([sample.t, value]);
						series.set(key, list);
					}
				}
			}
		}

		return [...series].sort(([a], [b]) => a.localeCompare(b)).map(([key, readings]) => {
			const values = readings.map(([, value]) => value);
			const [lastT, latest] = readings.at(-1);
			const summary: SeriesSummary = {
				"series": key,
				"latest": round(latest),
				"agoMs": now - lastT,
				"min": round(Math.min(...values)),
				"max": round(Math.max(...values)),
				"mean": round(values.reduce((sum, value) => sum + value, 0) / values.length),
				"samples": readings.length
			};

			if (points > 0) {
				const step = Math.max(1, Math.ceil(readings.length / points));

				summary.points = readings.filter((_, index) => index % step === 0 || index === readings.length - 1).map(([t, value]) => [
					now - t,
					round(value)
				]);
			}

			return summary;
		});
	}
}

function round(value: number): number {
	return Math.round(value * 100) / 100;
}

/** What spanMetrics reads of a record: util/logger's LogRecord, structurally. */
interface SpanRecord { "kind"?: string; "level"?: string; "span"?: string; "spanId"?: string; "durationMs"?: number; "context"?: Record<string, unknown> }

/**
 * Metrics from the timed spans every context already logs (`→ cdn` / `← cdn (12ms)`), with no code in the subsystems
 * that open them. Per `source/name` over the last `windowMs`: `rate` (ended per second), `errors` (ended with an error
 * logged inside them), `p50` and `p95` (ms), and `open` (begun, not yet ended). Hand it every record a collector sees
 * (`record`) and register `gauge`. A name idle for the whole window drops out; `top` keeps the busiest.
 */
export function spanMetrics({ windowMs = 10000, top = 30 }: { "windowMs"?: number; "top"?: number } = {}): { "record": (record: unknown) => void; "gauge": Gauge } {
	/** Begun and not yet ended, by span id: which series, and whether an error was logged inside. Bounded, for spans
	 *  that never end (their context went away). */
	const open = new Map<string, { "key": string; "errored": boolean }>();
	const ended = new Map<string, { "t": number; "ms"?: number; "errored": boolean }[]>();
	const keyOf = (record: SpanRecord): string => String(record.context?.["source"] ?? "?") + "/" + (record.span ?? "?");

	return {
		"record": (data) => {
			const record = data as SpanRecord | null;

			if (record?.spanId === undefined) {
				return;
			}

			if (record.kind === "span-open") {
				open.set(record.spanId, {
					"key": keyOf(record),
					"errored": false
				});

				if (open.size > 2000) {
					open.delete(open.keys().next().value as string);
				}
			} else if (record.kind === "span-close") {
				const begun = open.get(record.spanId);
				const key = begun?.key ?? keyOf(record);
				const list = ended.get(key) ?? [];

				open.delete(record.spanId);
				list.push({
					"t": Date.now(),
					"ms": record.durationMs,
					"errored": begun?.errored === true || record.level === "error" || record.level === "fatal"
				});
				ended.set(key, list);
			} else if (record.level === "error" || record.level === "fatal") {
				const begun = open.get(record.spanId);

				if (begun !== undefined) {
					begun.errored = true;
				}
			}
		},
		"gauge": () => {
			const since = Date.now() - windowMs;
			const openCount = new Map<string, number>();

			for (const { key } of open.values()) {
				openCount.set(key, (openCount.get(key) ?? 0) + 1);
			}

			const rows: [string, Record<string, number>, number][] = [];

			for (const key of new Set([
				...ended.keys(),
				...openCount.keys()
			])) {
				const recent = (ended.get(key) ?? []).filter((entry) => entry.t >= since);

				if (recent.length === 0) {
					ended.delete(key);
				} else {
					ended.set(key, recent);
				}

				const durations = recent.flatMap((entry) => (entry.ms === undefined
					? []
					: [entry.ms])).sort((a, b) => a - b);
				const at = (q: number): number => round(durations[Math.min(durations.length - 1, Math.floor(q * durations.length))]);
				const values: Record<string, number> = {};

				if (recent.length > 0) {
					values["rate"] = round(recent.length / (windowMs / 1000));
					values["errors"] = recent.filter((entry) => entry.errored).length;
				}

				if (durations.length > 0) {
					values["p50"] = at(0.5);
					values["p95"] = at(0.95);
				}

				if ((openCount.get(key) ?? 0) > 0) {
					values["open"] = openCount.get(key);
				}

				if (Object.keys(values).length > 0) {
					rows.push([key, values, recent.length + (openCount.get(key) ?? 0)]);
				}
			}

			if (rows.length === 0) {
				return undefined;
			}

			const out: Record<string, number> = {};

			for (const [key, values] of rows.sort((a, b) => b[2] - a[2]).slice(0, top)) {
				for (const [stat, value] of Object.entries(values)) {
					out[key + "." + stat] = value;
				}
			}

			return out;
		}
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { createHub } = await import("@brianjenkins94/hub");
	const { until } = await import("@brianjenkins94/util/until");
	const disposals: (() => void)[] = [];

	// a reporter publishes each gauge's reading on $sys.metrics under its source, a group's as name.key
	{
		const hub = createHub({ "id": "page" });
		const seen: MetricsSample[] = [];

		hub.subscribe(METRICS_SUBJECT + ".>", function(data) {
			seen.push(data as MetricsSample);
		});

		const metrics = reportMetrics(hub, { "intervalMs": 20 });
		let reads = 0;

		disposals.push(function() {
			metrics.dispose();
		});
		metrics.gauge("count", () => (reads += 1));
		metrics.gauge("memory", () => ({ "total": 3, "workbench": 2 }));
		await until("two samples", () => seen.length >= 2);

		assert.ok(seen.length >= 2, "sampled on the interval");
		assert.equal(seen[0].source, "page");
		assert.deepEqual(Object.keys(seen[0].values).sort(), ["count", "memory.total", "memory.workbench"]);
		assert.ok(seen[1].values["count"] > seen[0].values["count"], "each sample reads the gauge again");
	}

	// history keeps the last samples per source and summarizes each series over a window
	{
		const history = new MetricsHistory(3);
		const now = 100_000;

		for (let index = 0; index < 5; index++) {
			history.add({
				"source": "workbench",
				"t": now - 4000 + index * 1000,
				"values": { "memory.total": 10 + index, "longFrames": index % 2 }
			});
		}

		history.add({
			"source": "shell",
			"t": now,
			"values": { "longFrames": 7 }
		});
		history.add({ "not": "a sample" });

		assert.equal(history.read()["workbench"].length, 3, "only the last `keep` per source");
		assert.deepEqual(history.read(now - 1500)["workbench"].map((sample) => sample.t), [now - 1000, now]);

		const memory = history.summarize({ "match": "MEMORY", "now": now, "points": 2 });

		assert.deepEqual(memory.map((series) => series.series), ["workbench:memory.total"]);
		assert.deepEqual({ ...memory[0], "points": undefined }, {
			"series": "workbench:memory.total",
			"latest": 14,
			"agoMs": 0,
			"min": 12,
			"max": 14,
			"mean": 13,
			"samples": 3,
			"points": undefined
		});
		assert.deepEqual(memory[0].points, [
			[2000, 12],
			[0, 14]
		], "thinned, keeping the latest");
		assert.deepEqual(history.summarize({ "source": "shell", "now": now }).map((series) => series.series), ["shell:longFrames"]);
		assert.equal(history.summarize({ "sinceMs": 500, "now": now }).length, 3, "only readings inside the window");
	}

	// span metrics: rate, errors, p50/p95 and open per source/name, from the records alone
	{
		const spans = spanMetrics({ "windowMs": 10000 });
		const record = (kind: string, spanId: string, extra: Record<string, unknown> = {}) => {
			spans.record({
				"kind": kind,
				"level": kind === "span-open"
					? "trace"
					: "info",
				"span": "cdn",
				"spanId": spanId,
				"context": { "source": "sw" },
				...extra
			});
		};

		assert.equal(spans.gauge(), undefined, "nothing to report yet");

		for (let index = 0; index < 10; index++) {
			record("span-open", "s" + index);
			record("span-close", "s" + index, { "durationMs": (index + 1) * 10 });
		}

		record("span-open", "bad");
		record("log", "bad", { "level": "error", "message": "cdn failed" });
		record("span-close", "bad", { "durationMs": 500 });
		record("span-open", "hung");
		spans.record({
			"kind": "span-open",
			"level": "trace",
			"span": "ata",
			"spanId": "a1",
			"context": { "source": "workbench" }
		});

		const values = spans.gauge() as Record<string, number>;

		assert.equal(values["sw/cdn.rate"], 1.1, "11 ended in a 10 s window");
		assert.equal(values["sw/cdn.errors"], 1, "the one with an error logged inside it");
		assert.equal(values["sw/cdn.p50"], 60);
		assert.equal(values["sw/cdn.p95"], 500);
		assert.equal(values["sw/cdn.open"], 1, "the one still running");
		assert.equal(values["workbench/ata.open"], 1);
		assert.equal(values["workbench/ata.rate"], undefined, "none of it has ended");
	}

	for (const dispose of disposals) {
		dispose();
	}
}
