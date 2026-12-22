// What the workbench says of the workspace's records (F-68), to the shell's Backlog pane and to an agent.

// What an item says, as `backlog check` would: a question's text, what a planned feature waits on, a finding's message.
export interface Said { "part": "error" | "decide" | "regressed" | "planned" | "finding"; "label": string; "says": string; "title"?: string }

export interface FeatureSaid {
	"id": string;
	"title": string;
	"why": string;
	"state": string;
	// (decided, and not now)
	"parked"?: true;
	"parent"?: string;
	"needs": string[];
	"tests": number;
	// (the test files they're in, which its Run runs)
	"files": string[];
	// (what's to do about it)
	"items": Said[];
}

// What the Backlog pane shows.
export interface BacklogAnswer { "summary": string; "errors": Said[]; "features": FeatureSaid[]; "repository": Said[] }

// What's to do alone, for an agent (`backlog.work`, work_list).
export interface WorkAnswer {
	"summary": string;
	"errors": Said[];
	"features": { "id": string; "title": string; "state": string; "items": Said[] }[];
	"repository": Said[];
	"parked": { "id": string; "title": string; "why": string }[];
}
