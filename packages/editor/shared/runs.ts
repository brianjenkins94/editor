import type { RanTest } from "@brianjenkins94/util/silo/evidence";

export type RunKind = "service" | "task";

export interface RunCost {
	"ms": number;
	"longFrames": number;
	"longFramesMs": number;
	"peakMB"?: number;
	"afterMB"?: number;
	"grewMB"?: number;
}
export type RunState = "running" | "exited" | "failed" | "stopped";

export interface RunInfo {
	"id": string;
	"title": string;
	"kind": RunKind;
	"cwd": string;
	"origin": { "terminal": number } | { "other": string };
	"state": RunState;
	"startedAt": number;
	"endedAt"?: number;
	"exitCode"?: number;
	"port"?: number;
	"entry"?: string;
	"runtime"?: "tsval" | "almostnode" | "preview" | (string & {});
	"tests"?: RanTest[];
	"cost"?: RunCost;
}
