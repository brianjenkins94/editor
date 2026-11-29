import type { TestStanding } from "@brianjenkins94/util/silo/outcomes";
import type { Claim, Task, TaskState, TaskStatus } from "@brianjenkins94/util/silo/tasks";
import { parseTask, taskStates, taskSummary } from "@brianjenkins94/util/silo/tasks";

export const STATE_ORDER: TaskState[] = [
	"doing",
	"ready",
	"blocked",
	"done",
	"held",
	"dropped"
];

export interface TaskRow { "id": string; "task"?: Task; "unreadable"?: string; "status"?: TaskStatus }

const WORDS = 6;

export function taskRows(texts: ReadonlyMap<string, string>, standings: Iterable<TestStanding>): TaskRow[] {
	const read = new Map([...texts].map(([id, text]) => [
		id,
		parseTask(id, text)
	]));
	const tasks = new Map([...read].filter((entry): entry is [string, Task] => typeof entry[1] !== "string"));
	const states = taskStates(tasks, new Map([...standings].map((standing) => [standing.id, standing])));
	const rank = (row: TaskRow): number => (row.status === undefined
		? -1
		: STATE_ORDER.indexOf(row.status.state));

	return [...read].map(([id, each]): TaskRow => (typeof each === "string"
		? { "id": id, "unreadable": each }
		: {
				"id": id,
				"task": each,
				"status": states.get(id)
			})).toSorted((one, other) => rank(one) - rank(other) || (one.task?.title ?? one.id).localeCompare(other.task?.title ?? other.id));
}

export interface TaskAnswer {
	"summary": string;
	"tasks": ({ "id": string; "unreadable": string } | ({ "id": string; "state": TaskState; "waitingOn": string[]; "criteria": TaskStatus["criteria"] } & Omit<Task, "criteria">))[];
}

export function taskAnswer(rows: readonly TaskRow[], state?: TaskState): TaskAnswer {
	const read = rows.filter((row) => row.task !== undefined && row.status !== undefined);

	return {
		"summary": taskSummary(new Map(read.map((row) => [row.id, row.status!]))),
		"tasks": rows.filter((row) => state === undefined || row.status?.state === state).map((row) => (row.task === undefined || row.status === undefined
			? { "id": row.id, "unreadable": row.unreadable ?? "" }
			: { "id": row.id, ...row.task, "state": row.status.state, "waitingOn": row.status.waitingOn, "criteria": row.status.criteria }))
	};
}

export function withClaim(text: string, claim: Claim | undefined, today: string): string {
	const task = JSON.parse(text) as Record<string, unknown>;

	if (claim === undefined) {
		delete task["claim"];
	} else {
		task["claim"] = claim;
	}

	task["since"] = today;

	return JSON.stringify(task, null, 2) + "\n";
}

export function taskIdOf(title: string, taken: ReadonlySet<string>): string {
	const slug = title.toLowerCase().split(/[^a-z0-9]+/u).filter((word) => word !== "").slice(0, WORDS).join("-") || "task";
	let id = slug;

	for (let count = 2; taken.has(id); count += 1) {
		id = `${slug}-${String(count)}`;
	}

	return id;
}

export function newTaskText(title: string, feature: string | undefined, today: string): string {
	return JSON.stringify({
		"title": title,
		...feature === undefined
			? {}
			: { "feature": feature },
		"since": today
	}, null, 2) + "\n";
}

export const testFileOf = (id: string): string => id.slice(0, id.indexOf("#"));

export const testTitleOf = (id: string): string => id.slice(id.indexOf("#") + 1);
