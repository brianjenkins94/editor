import * as path from "node:path";
import * as fs from "@brianjenkins94/util/fs";
import { reachersText, reachKey, stableText } from "@brianjenkins94/util/silo/evidence";
import { initRepo } from "./git";

export const findAndReplace = {
	".backlog/config.json": {
		"prefixes": { "decision": "D", "feature": "F" }
	},
	".backlog/features/F-1 - Find-and-replace.json": {
		"title": "Find and replace",
		"why": "Search and replace across open files and the workspace.",
		"questions": [
			{ "id": "undo-scope", "text": "Is replace-all one undo step or one per file?" }
		]
	},
	".backlog/features/F-2 - Replace-in-selection.json": {
		"title": "Replace in selection",
		"why": "Limit a replace to the selected text.",
		"parent": "F-1",
		"owns": ["src/find/selection.ts"],
		"tests": [
			"src/find/selection.test.ts#Replace in selection › replaces only the selected text",
			"src/find/selection.test.ts#Replace in selection › keeps the selection after replacing"
		]
	},
	".backlog/decisions/D-1 - Replace-all-is-a-single-undo-step.json": {
		"title": "Replace-all is a single undo step",
		"features": ["F-1"],
		"answers": ["F-1#undo-scope"],
		"decision": "One replace-all is one undo step, across every file it changed."
	}
};

export const regularExpressions = {
	"title": "Replace with a regular expression",
	"why": "Match with a regular expression and use its groups in the replacement."
};

export const retitled = {
	...findAndReplace,
	".backlog/features/F-2 - Replace-in-selection.json": {
		...findAndReplace[".backlog/features/F-2 - Replace-in-selection.json"],
		"title": "Replace within the selection"
	}
};

const { title, why, questions } = findAndReplace[".backlog/features/F-1 - Find-and-replace.json"];

export const kept = {
	...retitled,
	".backlog/decisions/D-2 - Keep-the-file-name.json": {
		"title": "Keep the file name",
		"features": ["F-2"],
		"accepts": ["record.filename:F-2"],
		"decision": "F-2's file keeps its first title, so links to it from outside the repository still work."
	}
};

export const looped = {
	...findAndReplace,
	".backlog/features/F-1 - Find-and-replace.json": {
		"title": title,
		"why": why,
		"parent": "F-2",
		"questions": questions
	}
};

export const nested = {
	...findAndReplace,
	".backlog/features/F-1 - Find-and-replace.json": {
		"title": title,
		"why": why,
		"owns": ["src/find/"],
		"questions": questions
	}
};

export const run = {
	"type": "run",
	"id": "0b7e6a52-3c1f-4d8e-9a2b-5f6c7d8e9f01",
	"user": "ada",
	"commit": "4537099",
	"endedAt": "2026-12-01T10:00:00.000Z",
	"tests": [
		{ "id": "src/find/selection.test.ts#Replace in selection › replaces only the selected text", "outcome": "pass" }
	]
};

export const later = {
	...run,
	"id": "5d2c8f14-7a9b-4e3c-8d1f-2b6a9c0e4f73",
	"endedAt": "2026-12-02T10:00:00.000Z",
	"tests": [
		{ "id": "src/find/selection.test.ts#Replace in selection › replaces only the selected text", "outcome": "pass" },
		{ "id": "src/find/selection.test.ts#Replace in selection › keeps the selection after replacing", "outcome": "pass" }
	]
};

// Problems as a test holds them: all but each one's message, which says it in words that nothing reads, so rewording it
// breaks no test.
export function unworded<T extends { "message": string }>(problems: T | T[]) {
	const without = (problem: T) => Object.fromEntries(Object.entries(problem).filter(([name]) => name !== "message"));

	return Array.isArray(problems)
		? problems.map(without)
		: without(problems);
}

export function runLines(...runs: unknown[]) {
	return runs.map((each) => JSON.stringify(each) + "\n").join("");
}

// Evidence that a test or way in reached so many statements of each file, kept as the editor keeps it (D-10).
export function reachedBy(files: Record<string, number>, ran = { "file": "src/tabs.test.ts", "name": "Tabs › opens a file beside" }) {
	const ENV = ".silo/evidence/ada/default.preview.chromium-142.windows";
	const key = reachKey(ran.file, ran.name);

	return {
		[ENV + ".jsonl"]: reachersText([
			{
				...ran,
				"key": key,
				"at": "2026-12-03T10:00:00.000Z",
				"files": Object.keys(files)
			}
		]),
		...Object.fromEntries(Object.entries(files).map(([file, count]) => [
			`${ENV}/${file}.jsonl`,
			stableText(Array.from({ "length": count }, (_, index) => ({
				"span": file + String(index),
				"key": "bablr1",
				"runs": 1,
				"kind": "reached",
				"ran": true,
				"by": [key]
			})))
		]))
	};
}

export async function withRepo(files: Record<string, unknown>, run: (repo: string) => unknown) {
	const repo = await fs.mkdtemp(path.join(fs.tmpdir(), "backlog-"));

	try {
		for (const [file, contents] of Object.entries(files)) {
			await fs.mkdir(path.join(repo, path.dirname(file)), { "recursive": true });
			await fs.writeFile(path.join(repo, file), typeof contents === "string"
				? contents
				: JSON.stringify(contents, undefined, 2) + "\n");
		}

		await initRepo(repo);

		await run(repo);
	} finally {
		await fs.rm(repo, { "force": true, "recursive": true });
	}
}
