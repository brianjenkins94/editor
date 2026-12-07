import type { Logger } from "@brianjenkins94/util/logger";
import type { Problem } from "./check";
import type { Model } from "./load";
import { isEntry } from "@brianjenkins94/util/env";
import { log } from "@brianjenkins94/util/logger";

export function acceptedBy(model: Model, key: string, parent: Logger = log): string | undefined {
	using span = parent.span("backlog.decisions.accepted", { "key": key });

	return Object.keys(model.decisions).find((id) => (model.decisions[id]["accepts"] ?? []).includes(key));
}

// Each finding a decision accepts, marked with the decision. An error can't be accepted: it's fixed.
export function accepted(model: Model, problems: Problem[], parent: Logger = log): Problem[] {
	using span = parent.span("backlog.decisions.mark", { "problems": problems.length });

	return problems.map(function(problem) {
		const decision = problem.severity === "finding"
			? acceptedBy(model, problem.key, span)
			: undefined;

		return decision === undefined
			? problem
			: { ...problem, "acceptedBy": decision };
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { load } = await import("./load");
	const { kept, withRepo } = await import("./repo");

	await withRepo(kept, async function(repo) {
		const model = await load(repo);

		assert.equal(acceptedBy(model, "record.filename:F-2"), "D-2");
		assert.equal(acceptedBy(model, "record.filename:F-1"), undefined);
	});
}
