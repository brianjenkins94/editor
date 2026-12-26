import type { ToolFamily } from "../host";
import { defineTool, ok } from "@brianjenkins94/util/mcp/tool";
import { z } from "zod";
import { cut } from "../cut";
import { YIELD_MS } from "../host";

const INSTEAD = "send the line's output to a file (> .silo/local/out.txt) and search it, or read the part you need";

const terminal: ToolFamily = ({ request }) => [
	{
		"timeoutMs": 5000,
		"tool": defineTool({
			"name": "terminal_output",
			"config": {
				"description": "The terminals, as data: each one's number, whether it's open, the command it runs (a task's terminal), its latest output (ANSI escapes stripped) and what it's running (its runs: id, title, state). It reads what they printed; it doesn't run anything.",
				"inputSchema": {
					"terminal": z.number().optional().describe("Only this terminal (its number, from 1)."),
					"lines": z.number().optional().describe("The latest this many lines of each one's output (default 50).")
				}
			},
			"handler": async ({ "terminal": number, lines }, { signal }) => ok(request("terminal.state", { "terminal": number, "lines": lines }, signal))
		})
	},
	{
		"timeoutMs": 1_800_000,
		"tool": defineTool({
			"name": "terminal_run",
			"config": {
				"description": "Run a line in a terminal, as typing it there and pressing Enter does: in a new terminal, or in one you name, which keeps the cd and exports of the lines before. Its programs run under the capability gate and the policy, as a person's do. Waits for it to finish, or answers with the end of what it has printed so far while it goes on (running, for calls_wait); giving up on it (calls_wait's stop, a cancel, the timeout) stops it, as Ctrl+C does. Returns { terminal, exitCode, output }, output with ANSI escapes stripped, and past 30,000 characters its middle left out. A call the policy hasn't decided (a write, a fetch, a command a program starts) stops its run on its line and asks a person in the Margin: you get { terminal, output, asking: { capability, callee, resource, file, line, answer } } and the line waits there for them, so say what it's asking rather than waiting. A line that starts a server (npm run dev) doesn't finish: once it has served for 5 s you get { terminal, output, serving: { run, title, port } }, and it's left running, for terminal_output to read and runs_stop to stop.",
				"yieldMs": YIELD_MS,
				"inputSchema": {
					"line": z.string().describe("The line, as typed: one line, its commands joined with && or ;."),
					"terminal": z.number().optional().describe("Run it in this terminal (its number, from terminal_output or an earlier terminal_run); default, a new one.")
				}
			},
			"handler": async ({ line, "terminal": number }, context) => {
				const { output, ...ran } = await request("terminal.run", { "line": line, "terminal": number }, context) as { "output"?: string };

				return ok({
					...ran,
					"output": cut(output ?? "", INSTEAD)
				});
			}
		})
	}
];

export default terminal;
