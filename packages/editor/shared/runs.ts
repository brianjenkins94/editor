import type { RanTest } from "@brianjenkins94/util/silo/evidence";

export type RunKind = "service" | "task";

export type RunState = "running" | "exited" | "failed" | "stopped";

export interface RunInfo {
	"id": string;
	"title": string;
	"kind": RunKind;
	"cwd": string;
	// (in the background, started with & in a terminal: the line it was in went on)
	"origin": { "terminal": number; "background"?: true } | { "other": string };
	"state": RunState;
	"startedAt": number;
	"endedAt"?: number;
	"exitCode"?: number;
	"port"?: number;
	"served"?: true;
	"entry"?: string;
	"runtime"?: "tsval" | "almostnode" | "preview" | (string & {});
	"tests"?: RanTest[];
	"frozeMs"?: number;
	// (what it waits for, until it goes on)
	"waits"?: string;
	// (what it came to, where how it ended doesn't say)
	"said"?: string;
	// (how far along it is)
	"done"?: number;
	"of"?: number;
}
