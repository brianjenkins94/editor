import type { Model, Problem } from "@brianjenkins94/backlog";
import type { Logger } from "@brianjenkins94/util/logger";
import type { BeyondBaseline } from "@brianjenkins94/util/silo/evidence";
import * as path from "node:path";
import { accepted, isCode, ownersOf } from "@brianjenkins94/backlog";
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
	"find": (model: Model, file: string, text: string) => Way[];
}

const REGISTERS = [
	"registerCommand",
	"registerTextEditorCommand"
];

// A command an extension's package.json contributes is declared, and registering it uses it: its id is each string in
// the first argument (a ternary's both), or a string const of the file's that it names.
const commands: Recognizer = {
	"find": function(model, file, text) {
		if (path.posix.basename(file) === "package.json") {
			const contributed: { "command": string }[] = JSON.parse(text)["contributes"]?.["commands"] ?? [];

			return contributed.map((command) => ({ "key": "command|" + command.command, "file": file, "side": "declared" }));
		}

		if (!isCode(model, file) || !REGISTERS.some((name) => text.includes(name))) {
			return [];
		}

		const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
		const consts = new Map<string, string>();

		for (const statement of source.statements) {
			if (ts.isVariableStatement(statement)) {
				for (const declaration of statement.declarationList.declarations) {
					if (ts.isIdentifier(declaration.name) && declaration.initializer !== undefined && ts.isStringLiteralLike(declaration.initializer)) {
						consts.set(declaration.name.text, declaration.initializer.text);
					}
				}
			}
		}

		const ids: string[] = [];

		(function visit(node: ts.Node) {
			if (ts.isCallExpression(node) && node.arguments.length > 0) {
				const callee = ts.isPropertyAccessExpression(node.expression)
					? node.expression.name.text
					: node.expression.getText(source);

				if (REGISTERS.includes(callee)) {
					(function strings(argument: ts.Node) {
						if (ts.isStringLiteralLike(argument)) {
							ids.push(argument.text);
						} else if (ts.isIdentifier(argument) && consts.has(argument.text)) {
							ids.push(consts.get(argument.text));
						} else {
							ts.forEachChild(argument, strings);
						}
					})(node.arguments[0]);
				}
			}

			ts.forEachChild(node, visit);
		})(source);

		return ids.map((id) => ({ "key": "command|" + id, "file": file, "side": "used" }));
	}
};

const recognizers: Recognizer[] = [commands];

export function waysIn(model: Model, repo: string, parent: Logger = log): Way[] {
	using span = parent.span("silo.check.ways", { "repo": repo });

	return model.tracked.filter((file) => isCode(model, file) || path.posix.basename(file) === "package.json").flatMap(function(file) {
		const text = fs.readFileSync(path.join(repo, file));

		return recognizers.flatMap((recognizer) => recognizer.find(model, file, text));
	});
}

function deadEnds(model: Model, ways: Way[], parent: Logger = log): Problem[] {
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

function beyondBaseline(model: Model, repo: string, parent: Logger = log): Problem[] {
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
		...deadEnds(model, ways, span),
		...beyondBaseline(model, repo, span)
	], span);
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { load } = await import("@brianjenkins94/backlog");
	const { envelopeLine } = await import("@brianjenkins94/util/silo/evidence");
	const { unworded, withRepo } = await import("@brianjenkins94/backlog/repo");
	const { runEntry } = await import("./runs");

	const findAndReplace = {
		".backlog/config.json": {
			"prefixes": { "decision": "D", "feature": "F" }
		},
		".backlog/features/F-1 - Find-and-replace.json": {
			"title": "Find and replace",
			"why": "Search and replace across open files and the workspace.",
			"owns": ["src/find/"]
		},
		"src/find/package.json": {
			"name": "find",
			"contributes": {
				"commands": [
					{ "command": "editor.find", "title": "Find" },
					{ "command": "editor.findNext", "title": "Find Next" },
					{ "command": "editor.replace", "title": "Replace" }
				]
			}
		},
		"src/find/extension.ts": "const FIND = \"editor.find\";\n\nexport function activate(vscode, forward) {\n\tvscode.commands.registerCommand(FIND, () => undefined);\n\tvscode.commands.registerCommand(forward ? \"editor.findNext\" : \"editor.findPrevious\", () => undefined);\n}\n",
		"src/tabs.ts": "export {};\n"
	};

	// (a command contributed and never registered is a dead end)
	await withRepo(findAndReplace, async function(repo) {
		assert.deepEqual(unworded(check(await load(repo), repo)), [
			{
				"rule": "dead end",
				"key": "dead end:command|editor.replace",
				"severity": "error",
				"from": "silo",
				"features": ["F-1"]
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
			...findAndReplace["src/find/package.json"],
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
		assert.deepEqual(unworded(beyondBaseline(await load(repo), repo)), [
			{
				"rule": "baseline.beyond",
				"key": "baseline.beyond:ignore:net",
				"severity": "error",
				"from": "silo",
				"features": ["F-1"]
			},
			{
				"rule": "baseline.new",
				"key": "baseline.new:left-pad:fs:write",
				"severity": "error",
				"from": "silo",
				"features": []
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
