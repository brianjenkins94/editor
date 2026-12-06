import * as path from "node:path";
import { createTestHarness } from "wrangler";

const ROOT = path.join(import.meta.dirname, "..");

// The Worker as the tests run it: in workerd, built from wrangler.jsonc as `wrangler dev` builds it, with the test's own
// secrets and vars.
export function apiWorker({ secrets, vars = {} }: { "secrets": Record<string, string>; "vars"?: Record<string, string> }) {
	return createTestHarness({
		"root": ROOT,
		"workers": [
			{ "configPath": "wrangler.jsonc", "secrets": secrets, "vars": vars }
		]
	});
}
