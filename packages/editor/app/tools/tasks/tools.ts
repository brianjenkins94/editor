import type { ToolFamily } from "../host";
import { defineTool, ok } from "@brianjenkins94/util/mcp/tool";
import { z } from "zod";

const STATES = [
	"doing",
	"ready",
	"blocked",
	"done",
	"held",
	"dropped"
] as const;

const tasks: ToolFamily = ({ request }) => [
	{
		"timeoutMs": 60000,
		"tool": defineTool({
			"name": "tasks_list",
			"config": {
				"description": "The work to do, as the Tasks view shows it (Silo: Show Tasks): each task under .silo/tasks/<id>.json, the doing first, in its state as silo check computes it — done when every criterion names tests and each one's latest run (.silo/runs) passed; else dropped or held as claimed, blocked while a task it waits on isn't done, doing as claimed, or ready. Each has its title, why, the feature it serves (a ledger entry's name), blockedBy, claim and since, what it waits on that isn't done, and each criterion in words, met or not, with its tests' latest verdicts (`<file>#<title> › <title>`; `not run` if no run has it). One that doesn't read as a task says why. To run a task's tests, give their files to runs_tests; to say more than a title and feature, edit its file (files_edit), as a person does. Returns { summary, tasks: [{ id, title, state, feature?, why?, claim?, since?, blockedBy?, waitingOn, criteria: [{ says, met, tests: [{ id, verdict }] }] } | { id, unreadable }] }.",
				"inputSchema": {
					"state": z.enum(STATES).optional().describe("Only the tasks in this state.")
				}
			},
			"handler": async ({ state }, { signal }) => ok(request("silo.tasks.list", { "state": state }, signal))
		})
	},
	{
		"timeoutMs": 60000,
		"tool": defineTool({
			"name": "tasks_claim",
			"config": {
				"description": "Claim a task, as its menu in the Tasks view does: doing (it's being worked on), held (not now) or dropped (not to be done), or none to take a claim off. Done isn't claimed: its tests show it. Rewrites .silo/tasks/<id>.json with the claim and since (today), the rest as it was. Returns the task as tasks_list has it, in its state now.",
				"inputSchema": {
					"id": z.string().describe("The task's id, its file's name (from tasks_list)."),
					"claim": z.enum(["doing", "held", "dropped", "none"]).describe("The claim, or none to take it off.")
				}
			},
			"handler": async ({ id, claim }, { signal }) => ok(request("silo.tasks.claim", { "id": id, "claim": claim }, signal))
		})
	},
	{
		"timeoutMs": 60000,
		"tool": defineTool({
			"name": "tasks_new",
			"config": {
				"description": "Make a task, as Silo: New Task… does: from a title and, optionally, the active ledger feature it serves. Its id is the title's first words, apart from the ids taken. Its why, criteria (each in words with the tests that show it, by id `<file>#<title> › <title>`) and blockedBy go in its file after (files_edit), as a person adds them. Returns { id, path }.",
				"inputSchema": {
					"title": z.string().describe("What the work is."),
					"feature": z.string().optional().describe("The feature it serves: an active entry's name in .silo/features.json.")
				}
			},
			"handler": async ({ title, feature }, { signal }) => ok(request("silo.tasks.new", { "title": title, "feature": feature }, signal))
		})
	}
];

export default tasks;
