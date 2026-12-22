import type { DiffChange } from "./diff-view";
import { diffView } from "./diff-view";
import "theme/page";

const change: DiffChange = {
	"before": "export function greet(name) {\n\treturn \"Hello, \" + name;\n}\n" + "\n".repeat(12) + "greet(\"old\");",
	"after": "export function greet(name: string) {\n\treturn \"Hello, \" + name;\n}\n" + "\n".repeat(12) + "greet(\"new\");\ngreet(\"newer\");",
	"rows": [
		{ "type": "mod", "leftNo": 1, "rightNo": 1 },
		...Array.from({ "length": 14 }, (_, at) => ({ "type": "ctx" as const, "leftNo": at + 2, "rightNo": at + 2 })),
		{ "type": "mod", "leftNo": 16, "rightNo": 16 },
		{ "type": "add", "rightNo": 17 }
	]
};

function diffOf(shown: DiffChange) {
	const diff = diffView({ "name": "src/greet.ts" });

	diff.change = shown;

	return diff;
}

export const examples = {
	"Two changes, and what's between them folded": () => diffOf(change),
	"The second left out": () => diffOf({
		...change,
		"leftOut": [15, 16]
	})
};
