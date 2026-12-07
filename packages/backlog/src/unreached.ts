import type { Logger } from "@brianjenkins94/util/logger";
import type { Problem } from "./check";
import type { Model } from "./load";
import { isEntry } from "@brianjenkins94/util/env";
import { log } from "@brianjenkins94/util/logger";
import { isCode, ownersOf } from "./ownership";

// Each feature's code files that no kept run has reached (D-21). With no evidence at all, nothing has been run to tell.
export function unreached(model: Model, parent: Logger = log): Problem[] {
	using span = parent.span("backlog.unreached.unreached");

	if (model.reach === undefined) {
		return [];
	}

	const reached = new Set(Object.keys(model.reach.files));
	const owned = new Map<string, { "files": number; "missed": string[] }>();

	for (const file of model.tracked.filter((tracked) => isCode(model, tracked) && !tracked.endsWith(".d.ts"))) {
		for (const feature of ownersOf(model, file)) {
			const counted = owned.get(feature) ?? { "files": 0, "missed": [] };

			counted.files += 1;

			if (!reached.has(file)) {
				counted.missed.push(file);
			}

			owned.set(feature, counted);
		}
	}

	return [...owned].filter(([, { missed }]) => missed.length > 0).toSorted(([one], [other]) => one.localeCompare(other, undefined, { "numeric": true })).map(function([feature, { files, missed }]) {
		return {
			"rule": "code.unreached",
			"key": "code.unreached:" + feature,
			"severity": "finding",
			"from": "backlog",
			"features": [feature],
			"message": feature + "'s files no kept run has reached, " + String(missed.length) + " of " + String(files) + ": " + missed.join(", ") + ". Run what uses them in the editor, or remove what nothing uses."
		};
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { load } = await import("./load");
	const { nested, reachedBy, unworded, withRepo } = await import("./repo");

	// F-1 owns src/find/, and F-2 its selection.ts. A test reached the panel and the selection, not the history.
	const ran = {
		...nested,
		"src/find/panel.ts": "",
		"src/find/selection.ts": "",
		"src/find/history.ts": ""
	};

	await withRepo({
		...ran,
		...reachedBy({ "src/find/panel.ts": 3, "src/find/selection.ts": 2 })
	}, async function(repo) {
		const problems = unreached(await load(repo));

		assert.deepEqual(unworded(problems), [
			{
				"rule": "code.unreached",
				"key": "code.unreached:F-1",
				"severity": "finding",
				"from": "backlog",
				"features": ["F-1"]
			}
		]);
		assert.match(problems[0].message, /: src\/find\/history\.ts\./u);
	});

	await withRepo(ran, async function(repo) {
		assert.deepEqual(unreached(await load(repo)), []);
	});
}
