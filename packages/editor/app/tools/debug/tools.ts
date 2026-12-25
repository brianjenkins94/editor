import type { ToolFamily } from "../host";
import { defineTool, ok } from "@brianjenkins94/util/mcp/tool";
import { z } from "zod";

const SESSION = z.string().optional().describe("The session's id, from debug_start or debug_list. Leave it out when only one is going.");
const PROGRAM = z.string().describe("The file: relative to the workspace (src/index.ts) or absolute under it.");
const BREAKPOINTS = z.array(z.union([
	z.number().int().positive(),
	z.object({
		"line": z.number().int().positive(),
		"condition": z.string().optional().describe("Stops only where this expression holds: price > 10."),
		"hitCount": z.string().optional().describe("Stops once it's been reached this often: 5, or == 5, or % 5 for every fifth."),
		"logMessage": z.string().optional().describe("Logs this instead of stopping, each {expression} in it as what it's worth.")
	})
]));
const OUTCOME = "{ session, program, state (running, stopped or terminated), reason, thrown, line, code, locals: [{ name, value }], output }";

const debug: ToolFamily = ({ request }) => [
	{
		"timeoutMs": 60_000,
		"tool": defineTool({
			"name": "debug_start",
			"config": {
				"description": `Run a file under the editor's debugger, as F5 does (a debug session in its UI, stopping at its breakpoints), and get where it first stops or that it ended: ${OUTCOME}. Lines count from 1.`,
				"inputSchema": {
					"program": PROGRAM,
					"breakpoints": BREAKPOINTS.optional().describe("Lines to stop at in that file, in place of its breakpoints, as debug_breakpoints sets them."),
					"exceptions": z.enum(["all", "uncaught"]).optional().describe("Also stop where the program throws, before anything catches it, with what it threw in thrown: all, or uncaught for only what nothing catches. For this session alone, beside what's ticked in the Breakpoints view.")
				}
			},
			"handler": async ({ program, breakpoints, exceptions }, { signal }) => ok(request("debug.start", { "program": program, "breakpoints": breakpoints, "exceptions": exceptions }, signal, 60_000))
		})
	},
	{
		"tool": defineTool({
			"name": "debug_list",
			"config": {
				"description": `The debug sessions going, as the Call Stack view lists them: [${OUTCOME}].`,
				"inputSchema": {}
			},
			"handler": async (_args, { signal }) => ok(request("debug.sessions", undefined, signal))
		})
	},
	{
		"tool": defineTool({
			"name": "debug_state",
			"config": {
				"description": `Where a session is, without moving it, as the Call Stack and Variables views show it: ${OUTCOME}.`,
				"inputSchema": { "session": SESSION }
			},
			"handler": async ({ session }, { signal }) => ok(request("debug.state", { "session": session }, signal))
		})
	},
	{
		"timeoutMs": 60_000,
		"tool": defineTool({
			"name": "debug_step",
			"config": {
				"description": `Go on from a stop, as the debug toolbar does, and get where it stops next or that it ended: ${OUTCOME}. next steps over, stepIn into a call, stepOut out to its caller, continue to the next breakpoint, and stepBack back to the stop before, as the program was there.`,
				"inputSchema": {
					"action": z.enum([
						"continue",
						"next",
						"stepIn",
						"stepOut",
						"stepBack"
					]),
					"session": SESSION
				}
			},
			"handler": async ({ action, session }, { signal }) => ok(request("debug.step", { "action": action, "session": session }, signal, 60_000))
		})
	},
	{
		"tool": defineTool({
			"name": "debug_evaluate",
			"config": {
				"description": "What an expression is worth where a session is stopped, as the Debug Console says: { value, properties: [{ name, value }] }. The code runs in the program, so it can call its functions and set what it sees (total = 3).",
				"inputSchema": {
					"expression": z.string().describe("A TypeScript expression, in the call the program stopped in."),
					"session": SESSION
				}
			},
			"handler": async ({ expression, session }, { signal }) => ok(request("debug.evaluate", { "expression": expression, "session": session }, signal))
		})
	},
	{
		"tool": defineTool({
			"name": "debug_breakpoints",
			"config": {
				"description": "Set a file's breakpoints, in place of those it has, as the gutter does: VS Code's own, so they show in the editor and stop sessions going and to come. An empty list clears them.",
				"inputSchema": {
					"program": PROGRAM,
					"lines": BREAKPOINTS.describe("Lines, counting from 1, or lines with a condition, a hit count or a message to log.")
				}
			},
			"handler": async ({ program, lines }, { signal }) => ok(request("debug.breakpoints", { "program": program, "lines": lines }, signal))
		})
	},
	{
		"timeoutMs": 60_000,
		"tool": defineTool({
			"name": "debug_decide",
			"config": {
				"description": `Answer the call a session stopped at (reason capability: a write, a fetch or another call your policy hasn't decided), as the Margin's buttons do, and get where it stops next or that it ended: ${OUTCOME}. allow lets the call run, skip doesn't make it, deny fails it, and give-once has this call return value instead; the others alone are this call, -run every such call until the run ends, -always a rule in the person's policy. Answer only as the person has said to: otherwise say what it's asking.`,
				"inputSchema": {
					"choice": z.enum([
						"allow-once",
						"allow-run",
						"allow-always",
						"skip",
						"skip-run",
						"skip-always",
						"deny",
						"deny-run",
						"deny-always",
						"give-once"
					]),
					"value": z.unknown().optional().describe("What the call returns, for give-once"),
					"session": SESSION
				}
			},
			"handler": async ({ choice, value, session }, { signal }) => ok(request("debug.decide", { "choice": choice, "value": value, "session": session }, signal, 60_000))
		})
	},
	{
		"timeoutMs": 30_000,
		"tool": defineTool({
			"name": "debug_stop",
			"config": {
				"description": `End a debug session, as the toolbar's Stop does: ${OUTCOME}.`,
				"inputSchema": { "session": SESSION }
			},
			"handler": async ({ session }, { signal }) => ok(request("debug.stop", { "session": session }, signal, 30_000))
		})
	}
];

export default debug;
