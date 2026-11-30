import type { ToolFamily } from "../host";
import { defineTool, ok } from "@brianjenkins94/util/mcp/tool";

const work: ToolFamily = ({ request }) => [
	{
		"timeoutMs": 60000,
		"tool": defineTool({
			"name": "work_list",
			"config": {
				"description": "What's to do, by feature, as the Work view shows it (Silo: Show Work): derived from the feature ledger (.silo/features/, a file a feature), its tests' latest runs (.silo/runs) and silo's checks in Problems, nothing written down apart from the ledger. Each feature with something to do: a planned one (not started, under way, or built: its tests all there and passing, so the ledger should say active), failing tests (by id, `<file>#<title> › <title>`), each question still to decide about it (its `open`: a person's to answer), active and untested, and each check's finding on it with both ways out (change the code, or the decision); failing first. Then the findings about no feature (a file or way in no feature owns), and the parked features with why (and their open questions). To plan a feature, add it to the ledger with status `planned` and the tests that say it's done (files_edit); run a feature's tests with runs_tests. Returns { summary, features: [{ name, status, why, what?, area?, planned?, tests, items: [{ kind, says, check?, code?, decision?, tests? }] }], repository: [items], parked: [{ name, why, since, open? }] }.",
				"inputSchema": {}
			},
			"handler": async (_args, { signal }) => ok(request("silo.work", undefined, signal))
		})
	}
];

export default work;
