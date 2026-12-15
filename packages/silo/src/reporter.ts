import type { RanTest } from "@brianjenkins94/util/silo/evidence";
import type { TestEvent } from "node:test/reporters";

// (where this is, and its published copy where that is: node --test is given it by its place)
export const REPORTER = import.meta.url;

export interface Reported {
	"file": string;
	"titles": string[];
	"outcome": RanTest["outcome"];
	"ms": number;
	"at": string;
}

function outcomeOf(event: Extract<TestEvent, { "type": "test:pass" | "test:fail" }>): RanTest["outcome"] {
	if (event.data.skip !== undefined) {
		return "skip";
	}

	if (event.data.todo !== undefined) {
		return "todo";
	}

	return event.type === "test:pass"
		? "pass"
		: "fail";
}

export default async function *reporter(source: AsyncIterable<TestEvent>) {
	const open = new Map<string, { "tests": { "name": string; "parent": boolean }[]; "at": string }>();

	for await (const event of source) {
		if (event.type === "test:start") {
			const file = open.get(event.data.file) ?? {
				"tests": [],
				"at": new Date().toISOString()
			};

			file.tests.length = event.data.nesting;

			if (event.data.nesting > 0) {
				file.tests[event.data.nesting - 1].parent = true;
			}

			file.tests.push({ "name": event.data.name, "parent": false });
			open.set(event.data.file, file);
		} else if ((event.type === "test:pass" || event.type === "test:fail") && event.data.details.type !== "suite" && !open.get(event.data.file).tests[event.data.nesting].parent) {
			const reported: Reported = {
				"file": event.data.file,
				"titles": open.get(event.data.file).tests.slice(0, event.data.nesting + 1).map((test) => test.name),
				"outcome": outcomeOf(event),
				"ms": event.data.details.duration_ms,
				"at": open.get(event.data.file).at
			};

			yield JSON.stringify(reported) + "\n";
		}
	}
}
