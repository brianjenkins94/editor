import { isEntry } from "@brianjenkins94/util/env";

export interface Problem { "file": string; "line": number; "column": number; "source": "ts" | "eslint"; "code": string | number | null; "severity": string; "message": string }

// What a change made and fixed: each problem, and the changed files it's down to.
export interface ChangeProblems { "made": (Problem & { "by": string[] })[]; "fixed": (Problem & { "by": string[] })[]; "unchecked": string[] }

// (not by its line, which any change above it moves)
const sameness = ({ file, source, code, message }: Problem): string => JSON.stringify([file, source, code, message]);

// The problems in `now` past those `before` has of the same kind.
export function newlyIn(now: Problem[], before: Problem[]): Problem[] {
	const had = Map.groupBy(before, sameness);

	return [...Map.groupBy(now, sameness)].flatMap(([kind, problems]) => problems.slice(had.get(kind)?.length ?? 0));
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const unused = (line: number, name: string): Problem => ({ "file": "src/cart.ts", "line": line, "column": 7, "source": "eslint", "code": "no-unused-vars", "severity": "error", "message": `'${name}' is never used.` });

	// A problem that only moved is neither, and one said twice where it was said once is one more.
	assert.deepEqual(newlyIn([unused(9, "rate")], [unused(2, "rate")]), []);
	assert.deepEqual(newlyIn([unused(9, "rate"), unused(12, "rate"), unused(14, "tax")], [unused(2, "rate")]).map(({ line }) => line), [12, 14]);
}
