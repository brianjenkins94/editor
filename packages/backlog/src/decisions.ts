import type { Logger } from "@brianjenkins94/util/logger";
import type { Model } from "./load";
import { isEntry } from "@brianjenkins94/util/env";
import { log } from "@brianjenkins94/util/logger";

export function acceptedBy(model: Model, key: string, parent: Logger = log): string | undefined {
	using span = parent.span("backlog.decisions.accepted", { "key": key });

	return Object.keys(model.decisions).find((id) => (model.decisions[id]["accepts"] ?? []).includes(key));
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
