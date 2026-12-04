/**
 * perf_hooks shim - Performance measurement APIs
 * Wraps browser Performance API
 */

export const performance = globalThis.performance || {
	"now": () => Date.now(),
	"timeOrigin": Date.now(),
	"mark": () => {},
	"measure": () => {},
	"getEntries": () => [],
	"getEntriesByName": () => [],
	"getEntriesByType": () => [],
	"clearMarks": () => {},
	"clearMeasures": () => {},
	"clearResourceTimings": () => {}
};

export class PerformanceObserver {
	public constructor(_callback: (list: PerformanceObserverEntryList) => void) {}

	public observe(_options: { "entryTypes"?: string[]; "type"?: string }): void {}

	public disconnect(): void {}

	public takeRecords(): PerformanceEntry[] {
		return [];
	}

	public static supportedEntryTypes = [
		"mark",
		"measure",
		"resource",
		"navigation"
	];
}

export interface PerformanceObserverEntryList {
	"getEntries": () => PerformanceEntry[];
	"getEntriesByName": (name: string, type?: string) => PerformanceEntry[];
	"getEntriesByType": (type: string) => PerformanceEntry[];
}

export interface PerformanceEntry {
	"name": string;
	"entryType": string;
	"startTime": number;
	"duration": number;
}

// Histogram stub
export class Histogram {
	public min = 0;
	public max = 0;
	public mean = 0;
	public stddev = 0;
	public percentiles = new Map<number, number>();
	public exceeds = 0;

	public reset(): void {
		this.min = 0;
		this.max = 0;
		this.mean = 0;
		this.stddev = 0;
		this.percentiles.clear();
		this.exceeds = 0;
	}

	public percentile(percentile: number): number {
		return this.percentiles.get(percentile) || 0;
	}
}

export function createHistogram(): Histogram {
	return new Histogram();
}

export function monitorEventLoopDelay(options?: { "resolution"?: number }): Histogram {
	const histogram = new Histogram();

	return histogram;
}

export default {
	"performance": performance,
	"PerformanceObserver": PerformanceObserver,
	"createHistogram": createHistogram,
	"monitorEventLoopDelay": monitorEventLoopDelay
};
