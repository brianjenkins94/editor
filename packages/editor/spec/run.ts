import type { RunEnvelope } from "@brianjenkins94/util/silo/evidence";
import type { SpecResult } from ".";
import type { Took } from "../shared/coverage";
import type { Run } from "../workbench/runs";
import { testId } from "@brianjenkins94/util/silo/evidence";

// A spec's run is kept with each test's outcome, where the time of the editors it drove went, and what each test ran in place of what the spec's tests ran before.
export async function keepRun(run: Run, entry: string, results: SpecResult[], took: Took[] = []): Promise<RunEnvelope> {
	return run.keep({
		"exit": results.some((result) => result.outcome === "fail")
			? 1
			: 0,
		"tests": results.map((result) => ({
			"id": testId(entry, result.titles),
			"outcome": result.outcome
		})),
		"reach": {
			"tests": results.map((result) => ({
				"file": entry,
				"name": result.titles.join(" › "),
				"ran": result.ran ?? {}
			})),
			"replaced": (test) => test.file === entry
		},
		"took": took,
		"versions": Object.assign({}, ...results.map((result) => result.versions ?? {})) as Record<string, string>
	});
}
