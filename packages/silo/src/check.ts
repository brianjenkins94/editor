import type { Model, Problem } from "@brianjenkins94/backlog";
import type { Logger } from "@brianjenkins94/util/logger";
import type { BeyondBaseline } from "@brianjenkins94/util/silo/evidence";
import * as path from "node:path";
import { accepted, featureOfWay, isCode, ownersOf, stateOf } from "@brianjenkins94/backlog";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { log } from "@brianjenkins94/util/logger";
import { beyondBaseline as callsBeyond } from "@brianjenkins94/util/silo/evidence";
import { baselinePath } from "@brianjenkins94/util/silo/layout";
import ts from "typescript";

export interface Way {
	"key": string;
	"file": string;
	"side": "declared" | "used";
}

interface Recognizer {
	"kind": string;
	"find": (file: string, source: ts.SourceFile) => Way[];
}

const recognizers: Recognizer[] = [];

export function waysIn(model: Model, repo: string, parent: Logger = log): Way[] {
	using span = parent.span("silo.check.ways", { "repo": repo });

	return model.tracked.filter((file) => isCode(model, file)).flatMap(function(file) {
		const source = ts.createSourceFile(file, fs.readFileSync(path.join(repo, file)), ts.ScriptTarget.Latest, true);

		return recognizers.flatMap((recognizer) => recognizer.find(file, source));
	});
}

export function undeclared(model: Model, ways: Way[], parent: Logger = log): Problem[] {
	using span = parent.span("silo.check.undeclared");

	const first = ways.filter((way, index) => ways.findIndex((other) => other.key === way.key) === index);

	return first.filter((way) => featureOfWay(model, way.key, span) === undefined).map(function(way) {
		return {
			"rule": "entry.undeclared",
			"key": "entry.undeclared:" + way.key,
			"severity": "error",
			"from": "silo",
			"features": ownersOf(model, way.file),
			"message": "silo finds " + way.key + " in " + way.file + ", but no feature declares it. Add it to a feature's ways, or remove it."
		};
	});
}

export function gone(model: Model, ways: Way[], kinds: string[], parent: Logger = log): Problem[] {
	using span = parent.span("silo.check.gone");

	const found = ways.map((way) => way.key);
	const shipped = Object.keys(model.features).filter((id) => ["built", "regressed"].includes(stateOf(model, id, span)));

	return shipped.flatMap(function(id) {
		return (model.features[id]["ways"] ?? []).filter((way) => kinds.includes(way.split("|")[0]) && !found.includes(way)).map(function(way) {
			return {
				"rule": "entry.gone",
				"key": "entry.gone:" + way,
				"severity": "error",
				"from": "silo",
				"features": [id],
				"message": id + " declares " + way + ", but silo can't find it in the code. Remove it from " + id + "'s ways, or bring it back."
			};
		});
	});
}

export function deadEnds(model: Model, ways: Way[], parent: Logger = log): Problem[] {
	using span = parent.span("silo.check.dead");

	const used = ways.filter((way) => way.side === "used").map((way) => way.key);

	return ways.filter((way) => way.side === "declared" && !used.includes(way.key)).map(function(way) {
		return {
			"rule": "dead end",
			"key": "dead end:" + way.key,
			"severity": "error",
			"from": "silo",
			"features": ownersOf(model, way.file),
			"message": way.file + " declares " + way.key + ", but nothing in the code registers or reads it. Register it, or remove it from " + way.file + "."
		};
	});
}

function nameOf(spec: string) {
	return spec.lastIndexOf("@") > 0
		? spec.slice(0, spec.lastIndexOf("@"))
		: spec;
}

function adviceOf(call: BeyondBaseline) {
	if (call.kind === "new") {
		return ", but it isn't in the baseline. Run silo install to add it, or remove the package.";
	}

	return ", which its baseline doesn't allow" + (call.grew === undefined
		? ""
		: ": version " + call.grew + " gained it") + ". Allow it in the policy, or remove the package.";
}

export function beyondBaseline(model: Model, repo: string, parent: Logger = log): Problem[] {
	using span = parent.span("silo.check.baseline", { "repo": repo });

	const file = path.join(repo, baselinePath());

	if (!fs.existsSync(file)) {
		return [];
	}

	const problems: Problem[] = callsBeyond(model.runs, JSON.parse(fs.readFileSync(file))["packages"]).map(function(call) {
		return {
			"rule": "baseline." + call.kind,
			"key": "baseline." + call.kind + ":" + nameOf(call.package) + ":" + call.capability,
			"severity": "error",
			"from": "silo",
			"features": ownersOf(model, "npm:" + nameOf(call.package)),
			"message": call.package + " made a " + call.capability + " call (" + call.resource + ") in " + call.run.entry + adviceOf(call)
		};
	});

	return problems.filter((problem, index) => problems.findIndex((other) => other.key === problem.key) === index);
}

export function check(model: Model, repo: string, parent: Logger = log): Problem[] {
	using span = parent.span("silo.check.check", { "repo": repo });

	const ways = waysIn(model, repo, span);

	return accepted(model, [
		...undeclared(model, ways, span),
		...gone(model, ways, recognizers.map((recognizer) => recognizer.kind), span),
		...deadEnds(model, ways, span),
		...beyondBaseline(model, repo, span)
	], span);
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { load } = await import("@brianjenkins94/backlog");
	const { envelopeLine } = await import("@brianjenkins94/util/silo/evidence");
	const { withRepo } = await import("./repo");
	const { runEntry } = await import("./runs");

	const findAndReplace = {
		".backlog/config.json": {
			"prefixes": { "decision": "D", "feature": "F" }
		},
		".backlog/features/F-1 - Find-and-replace.json": {
			"title": "Find and replace",
			"why": "Search and replace across open files and the workspace.",
			"owns": ["src/find/"],
			"ways": ["command|editor.find"]
		},
		"src/find/extension.ts": "export {};\n",
		"src/tabs.ts": "export {};\n"
	};

	await withRepo(findAndReplace, async function(repo) {
		const model = await load(repo);

		assert.deepEqual(undeclared(model, [
			{ "key": "command|editor.find", "file": "src/find/extension.ts", "side": "used" },
			{ "key": "command|editor.replace", "file": "src/find/package.json", "side": "declared" },
			{ "key": "command|editor.replace", "file": "src/find/extension.ts", "side": "used" },
			{ "key": "command|tabs.close", "file": "src/tabs.ts", "side": "used" }
		]), [
			{
				"rule": "entry.undeclared",
				"key": "entry.undeclared:command|editor.replace",
				"severity": "error",
				"from": "silo",
				"features": ["F-1"],
				"message": "silo finds command|editor.replace in src/find/package.json, but no feature declares it. Add it to a feature's ways, or remove it."
			},
			{
				"rule": "entry.undeclared",
				"key": "entry.undeclared:command|tabs.close",
				"severity": "error",
				"from": "silo",
				"features": [],
				"message": "silo finds command|tabs.close in src/tabs.ts, but no feature declares it. Add it to a feature's ways, or remove it."
			}
		]);
	});

	const shipped = {
		...findAndReplace,
		".backlog/features/F-1 - Find-and-replace.json": {
			...findAndReplace[".backlog/features/F-1 - Find-and-replace.json"],
			"ways": [
				"command|editor.find",
				"command|editor.replace",
				"view|find.results"
			]
		},
		".backlog/features/F-2 - Tabs.json": {
			"title": "Tabs",
			"why": "Switch between open files.",
			"ways": ["command|tabs.close"]
		},
		".silo/runs/ada.jsonl": envelopeLine(runEntry("src/find/extension.ts", "node src/find/extension.ts", "2026-12-02T10:00:00.000Z", [
			{ "id": "src/find/extension.ts#", "outcome": "pass" }
		]))
	};

	await withRepo(shipped, async function(repo) {
		assert.deepEqual(gone(await load(repo), [
			{ "key": "command|editor.find", "file": "src/find/extension.ts", "side": "used" }
		], ["command"]), [
			{
				"rule": "entry.gone",
				"key": "entry.gone:command|editor.replace",
				"severity": "error",
				"from": "silo",
				"features": ["F-1"],
				"message": "F-1 declares command|editor.replace, but silo can't find it in the code. Remove it from F-1's ways, or bring it back."
			}
		]);
	});

	await withRepo(findAndReplace, async function(repo) {
		assert.deepEqual(deadEnds(await load(repo), [
			{ "key": "command|editor.find", "file": "src/find/package.json", "side": "declared" },
			{ "key": "command|editor.find", "file": "src/find/extension.ts", "side": "used" },
			{ "key": "command|editor.replace", "file": "src/find/package.json", "side": "declared" }
		]), [
			{
				"rule": "dead end",
				"key": "dead end:command|editor.replace",
				"severity": "error",
				"from": "silo",
				"features": ["F-1"],
				"message": "src/find/package.json declares command|editor.replace, but nothing in the code registers or reads it. Register it, or remove it from src/find/package.json."
			}
		]);
	});

	await withRepo(findAndReplace, async function(repo) {
		assert.deepEqual(beyondBaseline(await load(repo), repo), []);
	});

	const call = { "how": "made", "calls": 1 } as const;

	const packaged = {
		...findAndReplace,
		".backlog/features/F-1 - Find-and-replace.json": {
			...findAndReplace[".backlog/features/F-1 - Find-and-replace.json"],
			"owns": ["src/find/", "npm:ignore"]
		},
		"src/find/package.json": {
			"name": "find",
			"dependencies": { "ignore": "latest", "left-pad": "latest" }
		},
		".silo/baseline.json": {
			"packages": {
				"ignore": {
					"version": "7.0.0",
					"caps": ["fs:read"]
				}
			}
		},
		".silo/runs/ada.jsonl": [
			{
				...runEntry("src/find/extension.ts", "node src/find/extension.ts", "2026-12-01T10:00:00.000Z", []),
				"endedAt": "2026-12-01T10:00:01.000Z",
				"effects": [
					{
						...call,
						"package": "ignore@7.0.0",
						"capability": "net",
						"resource": "registry.npmjs.org"
					}
				]
			},
			{
				...runEntry("src/find/extension.ts", "node src/find/extension.ts", "2026-12-02T10:00:00.000Z", []),
				"endedAt": "2026-12-02T10:00:01.000Z",
				"effects": [
					{
						...call,
						"package": "ignore@7.0.0",
						"capability": "fs:read",
						"resource": ".gitignore"
					},
					{
						...call,
						"package": "ignore@7.0.0",
						"capability": "net",
						"resource": "registry.npmjs.org"
					},
					{
						...call,
						"package": "left-pad@1.3.0",
						"capability": "fs:write",
						"resource": "out.txt"
					}
				]
			}
		].map(envelopeLine).join("")
	};

	await withRepo(packaged, async function(repo) {
		assert.deepEqual(beyondBaseline(await load(repo), repo), [
			{
				"rule": "baseline.beyond",
				"key": "baseline.beyond:ignore:net",
				"severity": "error",
				"from": "silo",
				"features": ["F-1"],
				"message": "ignore@7.0.0 made a net call (registry.npmjs.org) in src/find/extension.ts, which its baseline doesn't allow. Allow it in the policy, or remove the package."
			},
			{
				"rule": "baseline.new",
				"key": "baseline.new:left-pad:fs:write",
				"severity": "error",
				"from": "silo",
				"features": [],
				"message": "left-pad@1.3.0 made a fs:write call (out.txt) in src/find/extension.ts, but it isn't in the baseline. Run silo install to add it, or remove the package."
			}
		]);
	});

	// (a decision accepts findings, as backlog's check has it: an error is still one)
	await withRepo({
		...packaged,
		".backlog/decisions/D-1 - Let-ignore-fetch.json": {
			"title": "Let ignore fetch",
			"features": ["F-1"],
			"accepts": ["baseline.beyond:ignore:net"],
			"decision": "ignore may reach the registry."
		}
	}, async function(repo) {
		const beyond = check(await load(repo), repo).find((problem) => problem.key === "baseline.beyond:ignore:net");

		assert.equal(beyond.severity, "error");
		assert.equal(beyond.acceptedBy, undefined);
	});
}
