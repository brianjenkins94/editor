import type { ToolFamily } from "../host";
import { defineTool, ok } from "@brianjenkins94/util/mcp/tool";
import { z } from "zod";
import { YIELD_MS } from "../host";

const runs: ToolFamily = ({ request }) => [
	{
		"timeoutMs": 300_000,
		"tool": defineTool({
			"name": "runs_affected",
			"config": {
				"description": "The tests the change since the last commit needs, as the Changes pane's Tests it needs shows them: those whose latest run, in anyone's kept evidence, ran a line the change touches, or whose own file changed. Each has its id (`<file>#<titles>`), its latest outcome, and stale when code it ran changed since that run (it hasn't run on this code: run it). why says, for each changed file, why it picked what it did: test (itself), lines run, lines not run, not run (no test ran it: then by importers, naming or package) or config (a package.json, a tsconfig or the policy: every test under it), or not code. Returns { tests: [{ id, file, outcome?, stale, reaches }], changed, why: [{ path, why, tests, by? }] }.",
				"inputSchema": {}
			},
			"handler": async (_args, { signal }) => ok(request("tests.affected", undefined, signal))
		})
	},
	{
		"timeoutMs": 1_800_000,
		"tool": defineTool({
			"name": "runs_tests",
			"config": {
				"description": "Run test files as Run File runs them (node:test in the editor's debugger, one file after another, each run kept) and get each test's outcome back, beside how it came out before (before), so a newly failing test reads apart from one failing all along. Without files, the stale ones runs_affected picks run. A file that stops at a call your policy hasn't decided is asking, in the Margin, and the files after it aren't run (left). A file that failed with no test failing has its output's end. Returns { files: [{ file, exit?, tests: [{ id, outcome, ms?, before? }], output?, asking?, running?, stopped? }], left }.",
				"yieldMs": YIELD_MS,
				"inputSchema": {
					"files": z.array(z.string()).optional().describe("Test files, from the workspace's root; default, the stale ones the change needs.")
				}
			},
			"handler": async ({ files }, context) => ok(request("tests.run", files === undefined
				? {}
				: { "files": files }, context))
		})
	},
	{
		"timeoutMs": 1_800_000,
		"tool": defineTool({
			"name": "runs_notice",
			"config": {
				"description": "What a test file's tests, or a module's inline tests, notice broken, as Tests: What This File's Tests Notice Broken checks it: they run whole, then again with a statement they ran left out, one at a time, until each has noticed one. One that notices none of them is a drop candidate (drop), marked in Problems, for a person to decide: say so, don't delete it. These runs write only to their temporary folder and start and fetch nothing, so a test that needs more is unchecked, with why and the last it said. They aren't kept, but what each test noticed is, so runs_suspects doesn't name it again until its file changes. Returns { file, runs, tests: [{ id, statements, tried, noticed?, unchecked? }], drop, unchecked?, said?, stopped? }.",
				"yieldMs": YIELD_MS,
				"inputSchema": {
					"file": z.string().describe("The test file, or module with inline tests, from the workspace's root.")
				}
			},
			"handler": async ({ file }, { signal }) => ok(request("tests.notice", { "file": file }, signal))
		})
	},
	{
		"tool": defineTool({
			"name": "runs_suspects",
			"config": {
				"description": "Which tests are worth checking with runs_notice, from the runs kept: the files whose tests have never failed, the most doubtful first, by how many versions of their code they've been green over, then how many runs. A test already found to notice something isn't named until its file changes, and one that couldn't be tried comes last, with why. Returns { suspects: [{ file, tests, runs, versions, unchecked? }], drop: the tests found to notice nothing, for a person to decide }.",
				"inputSchema": {}
			},
			"handler": async (_args, { signal }) => ok(request("tests.suspects", undefined, signal))
		})
	},
	{
		"tool": defineTool({
			"name": "runs_list",
			"config": {
				"description": "What's running in the editor, and what ran lately: every terminal's runs — a SERVICE runs until stopped (a dev server: `vite`, `npm run dev`, with its preview port), a TASK runs to completion (a `node` script) — each with its id, title, cwd, the terminal it came from, state (running / exited / failed / stopped), start and end times, exit code, and how long the editor froze while it ran (frozeMs).",
				"inputSchema": {}
			},
			"handler": async (_args, { signal }) => ok(request("runs.list", undefined, signal))
		})
	},
	{
		"tool": defineTool({
			"name": "runs_stop",
			"config": {
				"description": "Stop a running run (its id from runs_list). A test file's run (runs_tests') stops the whole run of tests it's in, the files after it not run, as Ctrl+C stops node --test. Returns { stopped }.",
				"inputSchema": {
					"id": z.string().describe("The run's id.")
				}
			},
			"handler": async ({ id }, { signal }) => ok({ "stopped": await request("runs.stop", { "id": id }, signal) })
		})
	}
];

export default runs;
