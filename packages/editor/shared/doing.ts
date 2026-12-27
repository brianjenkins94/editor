import type { RunState } from "./runs";

// What the editor has under way (F-228), newest first: the workbench publishes the whole list as it changes, to whoever's
// listening, and stops one asked to.
export const DOING = "doing";
export const DOING_STOP = "doing.stop";
export const DOING_OPEN = "doing.open";

export interface Doing {
	"id": string;
	"title": string;
	// (yours: it waits on the person)
	"state": "loading" | "waiting" | "yours" | RunState;
	"since": number;
	"endedAt"?: number;
	// (a server, which goes on until it's stopped)
	"serves"?: true;
	// (what it's waiting on, or how it's going or went)
	"says"?: string;
	"done"?: number;
	"of"?: number;
	"stops"?: true;
	"opens"?: { "path": string; "line": number };
}
