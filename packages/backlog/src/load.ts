import type { Logger } from "@brianjenkins94/util/logger";
import type { Reacher, RunEnvelope } from "@brianjenkins94/util/silo/evidence";
import type { Problem } from "./check";
import type { Decision, Feature, Kind } from "./records";
import * as path from "node:path";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { log } from "@brianjenkins94/util/logger";
import { parseRuns } from "@brianjenkins94/util/silo/evidence";
import { siloPaths } from "@brianjenkins94/util/silo/paths";
import { loadLocal, loadShared } from "@brianjenkins94/util/silo/reduce";
import { allRuns } from "@brianjenkins94/util/silo/runs";
import { filesOf } from "./git";

export interface Config {
	"prefixes": Record<Kind, string>;
	"code"?: string[];
	"api"?: string[];
}

export interface RecordFile {
	"kind": Kind;
	"id": string;
	"name": string;
	"archived": boolean;
	"text": string;
	"record"?: Feature | Decision;
}

// What each test and way in reached, as its latest run in anyone's evidence had it (D-10): each file's statements, by
// span, each with the tests that reached it (indices into `tests`).
export interface Reach { "tests": { "file": string; "name": string }[]; "files": Record<string, Record<string, number[]>> }

// (what one source keeps of reach, whole or as it's shared)
interface Reached { "reachers": Reacher[]; "files": Record<string, { "kind": string; "span": string; "by"?: string[] }[]> }

export interface Model {
	"repo": string;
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
	"reach": Reach | undefined;
	"problems": Problem[];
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

// Everyone's reach as one: what each person shares (.silo/evidence/<user>/<runtime>/) and what this machine has kept since,
// where a test or way in counts as its latest run, in whichever, had it.
function reachOf(repo): Reach | undefined {
	const latest = new Map<string, { "reacher": Reacher; "files": Reached["files"] }>();

	for (const { reachers, files } of [
		...loadShared(repo),
		...loadLocal(repo)
	] as Reached[]) {
		for (const reacher of reachers) {
			if ((latest.get(reacher.key)?.reacher.at ?? "") < reacher.at) {
				latest.set(reacher.key, { "reacher": reacher, "files": files });
			}
		}
	}

	if (latest.size === 0) {
		return undefined;
	}

	const chosen = [
		...latest.values()
	].toSorted((one, other) => one.reacher.file.localeCompare(other.reacher.file) || one.reacher.name.localeCompare(other.reacher.name));
	const files: Reach["files"] = {};

	for (const [kept, tests] of Map.groupBy(chosen.map((each, index) => ({ ...each, "index": index })), (each) => each.files)) {
		const indices = new Map(tests.map(({ reacher, index }) => [reacher.key, index]));
		// (many statements are reached by the same tests: a list is looked up once, and they share what it comes to)
		const lists = new Map<string, number[]>();

		function testsIn(by: string[]): number[] {
			const list = by.join("\0");
			let found = lists.get(list);

			if (found === undefined) {
				found = by.filter((key) => indices.has(key)).map((key) => indices.get(key)).toSorted((one, other) => one - other);
				lists.set(list, found);
			}

			return found;
		}

		for (const file of new Set(tests.flatMap(({ reacher }) => reacher.files))) {
			for (const line of (kept[file] ?? []).filter((each) => each.kind === "reached")) {
				const by = testsIn(line.by ?? []);

				if (by.length > 0) {
					files[file] ??= {};
					files[file][line.span] = files[file][line.span] === undefined
						? by
						: files[file][line.span].concat(by).toSorted((one, other) => one - other);
				}
			}
		}
	}

	return {
		"tests": chosen.map(({ reacher }) => ({ "file": reacher.file, "name": reacher.name })),
		"files": files
	};
}

export function pathOf(file: RecordFile) {
	return folderOf(file.kind, file.archived) + "/" + file.name;
}

export interface LoadOptions {
	"runs"?: string[];
}

export async function load(repo = ".", options: LoadOptions = {}, parent: Logger = log): Promise<Model> {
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

	const tracked = await filesOf(repo, span);

	return {
		"repo": repo,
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
		"runs": await allRuns(siloPaths(repo), ["saw"]),
		"current": (options["runs"] ?? []).flatMap((file) => parseRuns(fs.readFileSync(file))),
		"reach": reachOf(repo),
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
	}, async function(repo) {
		const model = await load(repo, {
			"runs": [
				path.join(repo, "ci.jsonl")
			]
		});

		assert.deepEqual(model.current.map((run) => run.id), [later.id]);
		assert.deepEqual(model.runs, []);
	});

	await withRepo(findAndReplace, async function(repo) {
		const model = await load(repo);

		assert.equal(model.features["F-1"].title, "Find and replace");
		assert.deepEqual(model.decisions["D-1"].answers, ["F-1#undo-scope"]);
		assert.deepEqual(model.problems, []);
	});

	// A test counts as its latest run had it, whoever ran it and wherever: ada's as this machine keeps it, grace's as she
	// shared it.
	const { reachKey, reachersText } = await import("@brianjenkins94/util/silo/evidence");
	const finds = {
		"key": reachKey("src/find.test.ts", "Find › finds"),
		"file": "src/find.test.ts",
		"name": "Find › finds",
		"files": ["src/find.ts"]
	};
	const replaces = {
		"key": reachKey("src/find.test.ts", "Find › replaces"),
		"file": "src/find.test.ts",
		"name": "Find › replaces",
		"files": ["src/find.ts"]
	};
	const reached = (spans: Record<string, string[]>) => runLines(...Object.entries(spans).map(([span, by]) => ({
		"span": span,
		"kind": "reached",
		"lastAt": "2026-12-04T10:00:00.000Z",
		"by": by
	})));

	await withRepo({
		...findAndReplace,
		".silo/local/evidence/ada/default.preview.chromium-142.windows.jsonl": reachersText([
			{ ...finds, "at": "2026-12-04T10:00:00.000Z" },
			{ ...replaces, "at": "2026-12-04T10:00:00.000Z" }
		]),
		".silo/local/evidence/ada/default.preview.chromium-142.windows/src/find.ts.jsonl": reached({
			"s1": [finds.key],
			"s2": [replaces.key]
		}),
		".silo/evidence/grace/default.preview.chromium.macos/src.jsonl": runLines({
			"key": finds.key,
			"file": finds.file,
			"name": finds.name,
			"at": "2026-12-04T11:00:00.000Z"
		}, {
			"group": "g1",
			"by": [finds.key]
		}, {
			"file": "src/find.ts",
			"group": "g1",
			"runs": 1,
			"spans": ["s3"]
		})
	}, async function(repo) {
		assert.deepEqual((await load(repo)).reach, {
			"tests": [
				{ "file": "src/find.test.ts", "name": "Find › finds" },
				{ "file": "src/find.test.ts", "name": "Find › replaces" }
			],
			"files": {
				"src/find.ts": {
					"s2": [1],
					"s3": [0]
				}
			}
		});
	});

	// Reach is read in time with the evidence, not with its tests times its files: 200 tests over the same 20 files.
	const many = Array.from({ "length": 200 }, (_, index) => ({
		"key": reachKey("src/find.test.ts", "Find › case " + index),
		"file": "src/find.test.ts",
		"name": "Find › case " + index,
		"files": [
			...Array.from({ "length": 20 }).keys()
		].map((file) => "src/find/" + file + ".ts"),
		"at": "2026-12-04T10:00:00.000Z"
	}));
	const spans = reached(Object.fromEntries(Array.from({ "length": 500 }, (_, span) => [
		"s" + span,
		[many[span % many.length].key]
	])));

	// (how long loading some of their reach takes, from the same files)
	async function took(reachers: typeof many): Promise<number> {
		let ms: number;

		await withRepo({
			...findAndReplace,
			".silo/local/evidence/ada/default.node.node-24.windows.jsonl": reachersText(reachers),
			...Object.fromEntries(many[0].files.map((file) => [".silo/local/evidence/ada/default.node.node-24.windows/" + file + ".jsonl", spans]))
		}, async function(repo) {
			const started = performance.now();
			const { reach } = await load(repo);

			ms = performance.now() - started;
			assert.equal(reach.tests.length, reachers.length);
		});

		return ms;
	}

	const one = await took(many.slice(0, 1));
	const all = await took(many);

	assert.ok(all < one * 20, "Reading 200 tests' reach took " + Math.round(all) + " ms, and one's " + Math.round(one) + ".");

	const broken = {
		...findAndReplace,
		".backlog/features/F-3 - Replace-with-a-regular-expression.json": "{\n  \"title\": \"Replace with a regular expression\",\n"
	};

	await withRepo(broken, async function(repo) {
		const model = await load(repo);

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
