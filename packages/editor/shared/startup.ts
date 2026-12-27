import type { Doing } from "./doing";
import { isEntry } from "@brianjenkins94/util/env";

// What the editor goes through before it's ready (F-228), in the order it's listed. The workbench and the shell each say
// how theirs goes, and the shell, which is there before either has begun, keeps them all.
export const STARTUP = "startup";

export type Step = "vscode" | "files" | "tools" | "extensions" | "repository";

export interface StepSaid { "step": Step; "state": "loading" | "exited" | "failed"; "title"?: string }

export interface Startup {
	"since": number;
	"endedAt"?: number;
	"steps": { "step": Step; "title": string; "state": "waiting" | StepSaid["state"] }[];
}

const TITLES: Record<Step, string> = {
	"vscode": "Loading VS Code",
	"files": "Opening your files",
	"tools": "Starting git, the terminal and the debugger",
	"extensions": "Loading extensions",
	"repository": "Looking for a repository"
};

export function startup(since: number): Startup {
	return {
		"since": since,
		"steps": Object.entries(TITLES).map(([step, title]) => ({
			"step": step as Step,
			"title": title,
			"state": "waiting"
		}))
	};
}

const isOver = ({ state }: Startup["steps"][number]): boolean => state === "exited" || state === "failed";

// How it stands once a step says how it goes. One that's over stays so, until VS Code is loaded again, as when its frame
// reloads: then every step is gone through again but the repository's, which the shell looks for once.
export function stepped(before: Startup, { step, state, title }: StepSaid, now: number): Startup {
	const from = step === "vscode" && state === "loading" && isOver(before.steps[0])
		? {
				...startup(now),
				"steps": startup(now).steps.map((each, at) => (each.step === "repository"
					? before.steps[at]
					: each))
			}
		: before;
	const steps = from.steps.map((each) => (each.step === step && !isOver(each)
		? { ...each, "state": state, "title": title ?? each.title }
		: each));

	return {
		"since": from.since,
		"endedAt": from.endedAt ?? (steps.every(isOver)
			? now
			: undefined),
		"steps": steps
	};
}

// The steps, each as something under way, until they're over; then one line that says so, and what went wrong.
export function doingOf({ since, endedAt, steps }: Startup): Doing[] {
	if (endedAt === undefined) {
		const at = steps.findIndex((each) => !isOver(each));

		return steps.map(({ step, title, state }, index) => ({
			"id": `startup:${step}`,
			"title": title,
			"state": index === at
				? "loading"
				: state,
			"since": since,
			"done": steps.filter(isOver).length,
			"of": steps.length
		}));
	}

	const failed = steps.filter(({ state }) => state === "failed").map(({ title }) => title);

	return [
		{
			"id": "startup",
			"title": failed.length === 0
				? "Ready"
				: "Started, but not all of it",
			"state": failed.length === 0
				? "exited"
				: "failed",
			"since": since,
			"endedAt": endedAt,
			"says": failed.length === 0
				? `in ${String(Math.max(1, Math.round((endedAt - since) / 1000)))} s`
				: `failed: ${failed.join(", ")}`
		}
	];
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const said = (from: Startup, ...all: [Step, StepSaid["state"]][]) => all.reduce((now, [step, state]) => stepped(now, { "step": step, "state": state }, 5000), from);
	const going = (from: Startup) => doingOf(from).filter(({ state }) => state === "loading").map(({ title, done, of }) => [title, done, of]);

	// before anything's said it's already going, and steps that end out of order count
	assert.deepEqual(going(startup(1000)), [
		["Loading VS Code", 0, 5]
	]);
	assert.deepEqual(going(said(startup(1000), ["vscode", "exited"], ["repository", "exited"])), [
		["Opening your files", 2, 5]
	]);

	const ready = said(startup(1000), ["vscode", "exited"], ["files", "exited"], ["tools", "exited"], ["repository", "exited"], ["extensions", "exited"]);

	assert.deepEqual(doingOf(ready).map(({ title, state, says }) => [title, state, says]), [
		["Ready", "exited", "in 4 s"]
	]);
	// a repository loaded later isn't the editor starting
	assert.equal(said(ready, ["repository", "loading"]).endedAt, 5000);
	// its frame reloaded goes through it again, the repository kept
	assert.deepEqual(going(said(ready, ["vscode", "loading"])), [
		["Loading VS Code", 1, 5]
	]);
	// what failed is said
	assert.equal(doingOf(said(startup(1000), ["vscode", "exited"], ["files", "failed"], ["tools", "exited"], ["repository", "exited"], ["extensions", "exited"]))[0].says, "failed: Opening your files");
}
