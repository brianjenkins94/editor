import type { Logger } from "@brianjenkins94/util/logger";
import type { RunEnvelope } from "@brianjenkins94/util/silo/evidence";
import type { Problem } from "./check";
import type { Decision, Feature, Kind } from "./records";
import * as path from "node:path";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { log } from "@brianjenkins94/util/logger";
import { parseRuns } from "@brianjenkins94/util/silo/evidence";
import { lastRunReachPath } from "@brianjenkins94/util/silo/layout";
import { siloPaths } from "@brianjenkins94/util/silo/paths";
import { loadRuns } from "@brianjenkins94/util/silo/runs";
import { filesOf } from "./git";

export interface Config {
	"prefixes": Record<Kind, string>;
	"code"?: string[];
}

export interface RecordFile {
	"kind": Kind;
	"id": string;
	"name": string;
	"archived": boolean;
	"text": string;
	"record"?: Feature | Decision;
}

export interface Model {
	"config": Config;
	"features": Record<string, Feature>;
	"decisions": Record<string, Decision>;
	"archive": {
		"features": Record<string, Feature>;
		"decisions": Record<string, Decision>;
	};
	"files": RecordFile[];
	"tracked": string[];
	"packages": string[];
	"today": string;
	"runs": RunEnvelope[];
	"current": RunEnvelope[];
	"reach": ReachRecord | undefined;
	"problems": Problem[];
}

export type TestRuns = (number | [number, number])[];

export interface ReachRecord {
	"version": 3;
	"at": string;
	"tests": { "file": string; "name": string }[];
	"files": Record<string, Record<string, TestRuns>>;
}

export function parseReach(text: string): ReachRecord | undefined {
	const record = JSON.parse(text) as { "version"?: unknown };

	return record.version === 3 ? record as ReachRecord : undefined;
}

function folderOf(kind: Kind, archived: boolean) {
	return ".backlog/" + (archived
		? "archive/"
		: "") + kind + "s";
}

function filesIn(repo, kind: Kind, archived: boolean): RecordFile[] {
	const folder = path.join(repo, folderOf(kind, archived));

	if (!fs.existsSync(folder)) {
		return [];
	}

	return fs.readdirSync(folder).filter((name) => name.endsWith(".json")).map(function(name) {
		const text = fs.readFileSync(path.join(folder, name));
		let record;

		try {
			record = JSON.parse(text);
		} catch {}

		return {
			"kind": kind,
			"id": name.slice(0, name.indexOf(" - ")),
			"name": name,
			"archived": archived,
			"text": text,
			...record === undefined
				? {}
				: { "record": record }
		};
	});
}

function packagesOf(repo, tracked: string[]) {
	const manifests = tracked.filter((file) => file === "package.json" || file.endsWith("/package.json")).map((file) => JSON.parse(fs.readFileSync(path.join(repo, file))));

	return [
		...new Set(manifests.flatMap((manifest) => [
			...Object.keys(manifest["dependencies"] ?? {}),
			...Object.keys(manifest["devDependencies"] ?? {})
		]))
	].toSorted().map((name) => "npm:" + name);
}

export function pathOf(file: RecordFile) {
	return folderOf(file.kind, file.archived) + "/" + file.name;
}

export interface LoadOptions {
	"runs"?: string[];
}

export function load(repo = ".", options: LoadOptions = {}, parent: Logger = log): Model {
	using span = parent.span("backlog.load.load", { "repo": repo });

	const files = [
		...filesIn(repo, "feature", false),
		...filesIn(repo, "decision", false),
		...filesIn(repo, "feature", true),
		...filesIn(repo, "decision", true)
	];

	function recordsOf<T>(kind: Kind, archived: boolean): Record<string, T> {
		return Object.fromEntries(files.filter((file) => file.kind === kind && file.archived === archived && file["record"] !== undefined).map((file) => [
			file.id,
			file["record"] as T
		]));
	}

	const tracked = filesOf(repo, span);

	return {
		"config": JSON.parse(fs.readFileSync(path.join(repo, ".backlog", "config.json"))),
		"features": recordsOf<Feature>("feature", false),
		"decisions": recordsOf<Decision>("decision", false),
		"archive": {
			"features": recordsOf<Feature>("feature", true),
			"decisions": recordsOf<Decision>("decision", true)
		},
		"files": files,
		"tracked": tracked,
		"packages": packagesOf(repo, tracked),
		"today": new Date().toISOString().slice(0, "YYYY-MM-DD".length),
		"runs": loadRuns(siloPaths(repo)),
		"current": (options["runs"] ?? []).flatMap((file) => parseRuns(fs.readFileSync(file))),
		"reach": fs.existsSync(path.join(repo, lastRunReachPath())) ? parseReach(fs.readFileSync(path.join(repo, lastRunReachPath()))) : undefined,
		"problems": files.filter((file) => file["record"] === undefined).map(function(file) {
			return {
				"rule": "record.invalid",
				"key": "record.invalid:" + pathOf(file),
				"severity": "error",
				"from": "backlog",
				"features": [],
				"message": file.name + " isn't valid JSON."
			};
		})
	};
}

// TODO: False under `npx tsx backlog`, where argv[1] is the folder; lib's isEntry should treat a folder as its index
if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { findAndReplace, later, runLines, withRepo } = await import("./repo");

	await withRepo({
		...findAndReplace,
		"ci.jsonl": runLines(later)
	}, function(repo) {
		const model = load(repo, {
			"runs": [
				path.join(repo, "ci.jsonl")
			]
		});

		assert.deepEqual(model.current.map((run) => run.id), [later.id]);
		assert.deepEqual(model.runs, []);
	});

	await withRepo(findAndReplace, function(repo) {
		const model = load(repo);

		assert.equal(model.features["F-1"].title, "Find and replace");
		assert.deepEqual(model.decisions["D-1"].answers, ["F-1#undo-scope"]);
		assert.deepEqual(model.problems, []);
	});

	const broken = {
		...findAndReplace,
		".backlog/features/F-3 - Replace-with-a-regular-expression.json": "{\n  \"title\": \"Replace with a regular expression\",\n"
	};

	await withRepo(broken, function(repo) {
		const model = load(repo);

		assert.equal(model.features["F-3"], undefined);
		assert.deepEqual(model.problems.map((problem) => [
			problem.rule,
			problem.key,
			problem.severity,
			problem.features
		]), [
			[
				"record.invalid",
				"record.invalid:.backlog/features/F-3 - Replace-with-a-regular-expression.json",
				"error",
				[]
			]
		]);
	});
}
