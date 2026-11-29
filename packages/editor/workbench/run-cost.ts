import type { RunCost } from "../shared/runs";

const KEEP_AWAITING = 10;

interface Open { "at": number; "longFrames": number; "longFramesMs": number; "fromMB"?: number; "peakMB"?: number }

export interface RunCosts {
	"started": (id: string) => void;
	"ended": (id: string) => RunCost | undefined;
	"longFrame": (startTime: number, duration: number) => void;
	"memory": (totalMB: number) => void;
	"gauge": () => Record<string, number>;
}

export function createRunCosts(now: () => number = () => performance.now()): RunCosts {
	const open = new Map<string, Open>();
	const awaiting: { "cost": RunCost; "fromMB"?: number }[] = [];
	let lastMB: number | undefined;
	let last: RunCost | undefined;
	let ended = 0;

	return {
		"started": (id) => {
			open.set(id, { "at": now(), "longFrames": 0, "longFramesMs": 0, ...lastMB === undefined ? {} : { "fromMB": lastMB } });
		},
		"ended": (id) => {
			const run = open.get(id);

			if (run === undefined) {
				return undefined;
			}

			open.delete(id);
			ended += 1;
			last = {
				"ms": Math.round(now() - run.at),
				"longFrames": run.longFrames,
				"longFramesMs": Math.round(run.longFramesMs),
				...run.peakMB === undefined ? {} : { "peakMB": Math.round(run.peakMB) },
				...run.peakMB === undefined || run.fromMB === undefined ? {} : { "grewMB": Math.round(run.peakMB - run.fromMB) }
			};
			awaiting.push({ "cost": last, ...run.fromMB === undefined ? {} : { "fromMB": run.fromMB } });
			awaiting.splice(0, Math.max(0, awaiting.length - KEEP_AWAITING));

			return last;
		},
		"longFrame": (startTime, duration) => {
			for (const run of open.values()) {
				const inside = startTime + duration - Math.max(startTime, run.at);

				if (inside > 0) {
					run.longFrames += 1;
					run.longFramesMs += inside;
				}
			}
		},
		"memory": (totalMB) => {
			lastMB = totalMB;

			for (const { cost, fromMB } of awaiting.splice(0)) {
				cost.afterMB = Math.round(totalMB);

				if (fromMB !== undefined) {
					cost.grewMB = Math.round(Math.max(cost.peakMB ?? 0, totalMB) - fromMB);
				}
			}

			for (const run of open.values()) {
				run.peakMB = Math.max(run.peakMB ?? 0, totalMB);
			}
		},
		"gauge": () => ({
			"running": open.size,
			"ended": ended,
			...last === undefined ? {} : Object.fromEntries(Object.entries(last).map(([name, value]) => [`last.${name}`, value]))
		})
	};
}

export function observeLongFrames(win: Window, costs: RunCosts): void {
	const Observer = (win as Window & { "PerformanceObserver"?: typeof PerformanceObserver }).PerformanceObserver;

	if (Observer?.supportedEntryTypes.includes("long-animation-frame") !== true) {
		return;
	}

	new Observer((list) => {
		for (const entry of list.getEntries()) {
			costs.longFrame(entry.startTime, entry.duration);
		}
	}).observe({ "type": "long-animation-frame" });
}

export const runCosts = createRunCosts();
