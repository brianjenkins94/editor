import type { Logger } from "@brianjenkins94/util/logger";
import type { WsConsumer } from "@brianjenkins94/util/silo/detect";
import type { RunEnvelope } from "@brianjenkins94/util/silo/evidence";
import type { Policy, Predicate, Rule } from "@brianjenkins94/util/silo/policy";
import type * as vscodeApi from "vscode";
import { failureText } from "@brianjenkins94/editor-api/failures";
import { localOf } from "@brianjenkins94/editor-api/git";
import { isEntry } from "@brianjenkins94/util/env";
import { detect } from "@brianjenkins94/util/silo/detect";
import { parseRuns } from "@brianjenkins94/util/silo/evidence";
import { baselinePath, policyPath } from "@brianjenkins94/util/silo/layout";
import { parsePolicy, ruleMatches } from "@brianjenkins94/util/silo/policy";
import { fs } from "@zenfs/core";
import { readText } from "./runs";

const ENOUGH_RUNS = 5;

const CODE = "**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}";

const SETTLE_MS = 500;

function targetsOf(when: Predicate): string[] {
	return "predicates" in when
		? when.predicates.flatMap(targetsOf)
		: [when.target_id];
}

// (an allow rule about calls, what a run's effects can say was used: one about a package or a trigger isn't)
const judged = (rule: Rule): boolean => rule.then.some((action) => action.action_id === "allow") && targetsOf(rule.when).every((target) => target === "capability" || target === "resource");

// The allow rules no run has used (F-64): once enough runs have been kept since a rule was added, none made or was given
// a call it covers.
export function unconfirmed(policy: Policy, runs: RunEnvelope[]): { "rule": Rule; "index": number; "runs": number }[] {
	return policy.rules.flatMap((rule, index) => {
		if (!judged(rule)) {
			return [];
		}

		const since = runs.filter((run) => rule.added === undefined || run.endedAt >= rule.added);
		const used = since.some((run) => (run.effects ?? []).some((effect) => (effect.how === "made" || effect.how === "given") && ruleMatches(rule, { "capability": effect.capability, "resource": effect.resource })));

		return !used && since.length >= ENOUGH_RUNS
			? [
					{ "rule": rule, "index": index, "runs": since.length }
				]
			: [];
	});
}

// (whether a rule's capability rows hold for a capability: undefined where a row's about something else)
function holdsOf(when: Predicate, then: Rule["then"], capability: string): boolean | undefined {
	if (!("predicates" in when)) {
		return when.target_id === "capability"
			? ruleMatches({
					"when": {
						"logicalType_id": "all",
						"predicates": [when]
					},
					"then": then
				}, { "capability": capability })
			: undefined;
	}

	const each = when.predicates.map((predicate) => holdsOf(predicate, then, capability));
	const any = each.includes(true);
	const unknown = each.includes(undefined);

	if (when.logicalType_id === "any") {
		return any || (unknown
			? undefined
			: false);
	}

	if (when.logicalType_id === "none") {
		return !any && (unknown
			? undefined
			: true);
	}

	return !each.includes(false) && (unknown
		? undefined
		: true);
}

// What could make a call a rule covers: each file or dependency whose capabilities the rule's could be.
export function callersOf(rule: Rule, capabilities: Map<string, string[]>): string[] {
	return [
		...capabilities
	].filter(([, can]) => can.some((capability) => holdsOf(rule.when, rule.then, capability) !== false)).map(([file]) => file).toSorted();
}

function sayUnconfirmed(runs: number, callers: string[], dependencies: string[]): string {
	const unused = `No run has used this allow rule: ${String(runs)} kept since it was added`;
	const some = (names: string[]): string => `${names[0]}${names.length > 1
		? ` and ${String(names.length - 1)} more`
		: ""}`;

	if (callers.length > 0) {
		return `${unused}, but ${some(callers)} can make the call: a run that reaches it would confirm it.`;
	}

	return dependencies.length === 0
		? `${unused}, and neither the workspace's own code nor its dependencies, as it uses them, can make the call. Take it out.`
		: `${unused}, and none of the workspace's own code can make the call, but ${some(dependencies)} can, as the code uses it: a run that reaches that use would confirm it.`;
}

// (each dependency the code uses, by what the baseline says it can do)
export function dependenciesOf(consumer: Record<string, WsConsumer> | undefined): Map<string, string[]> {
	const can = new Map<string, string[]>();

	for (const entries of Object.values(consumer ?? {})) {
		for (const [spec, entry] of Object.entries(entries).filter(([, each]) => each.kind === "package")) {
			can.set(spec, [
				...new Set([
					...can.get(spec) ?? [],
					...entry.caps
				])
			]);
		}
	}

	return can;
}

// (every run kept here: every user's shared ones, and this machine's own)
function runsIn(root: string): RunEnvelope[] {
	const runs = [`${root}/.silo/runs`, `${root}/.silo/local/runs`, `${root}/.silo/local/raw`].filter((folder) => fs.existsSync(folder)).flatMap((folder) => fs.readdirSync(folder).filter((name) => name.endsWith(".jsonl")).flatMap((name) => parseRuns(readText(`${folder}/${name}`))));

	// (one shared since is still here as it ended: the same run)
	return [
		...new Map(runs.map((run) => [run.id, run])).values()
	];
}

function policyFilesIn(root: string): string[] {
	const mine = `${root}/.silo/policy`;

	return [
		`${root}/${policyPath()}`,
		...fs.existsSync(mine)
			? fs.readdirSync(mine).filter((name) => name.endsWith(".json")).map((name) => `${mine}/${name}`)
			: []
	].filter((file) => fs.existsSync(file));
}

function whenOffsets(text: string): number[] {
	return [
		...text.matchAll(/"when"/gu)
	].map((match) => match.index);
}

// Each allow rule no run has used, on it in its policy file, with what could still make the call, and a quick fix that
// takes it out; checked again as runs are kept and policy files change (F-64).
export function installCapabilityConfirm(vscode: typeof vscodeApi, parent: Logger): void {
	const problems = vscode.languages.createDiagnosticCollection("capabilities-confirmed");
	// (each file's capabilities, kept while it's unchanged, by its size and when it was written)
	const known = new Map<string, { "stamp": string; "can": string[] }>();

	const codeIn = async (root: vscodeApi.Uri): Promise<Map<string, string[]>> => {
		const uris = (await vscode.workspace.findFiles(new vscode.RelativePattern(root, CODE), "{**/node_modules/**,**/.*/**}")).filter((uri) => !/\.d\.[cm]?ts$/u.test(uri.path));
		const each = uris.map((uri): [string, string[]] => {
			const { mtimeMs, size } = fs.statSync(uri.path);
			const stamp = `${String(size)}@${String(mtimeMs)}`;
			const kept = known.get(uri.path);
			const can = kept?.stamp === stamp
				? kept.can
				: detect(readText(uri.path));

			known.set(uri.path, { "stamp": stamp, "can": can });

			return [
				vscode.workspace.asRelativePath(uri, false),
				can
			];
		});

		return new Map(each.filter(([, can]) => can.length > 0));
	};

	const check = async (): Promise<void> => {
		using span = parent.span("editor.workbench.capability-confirm.check");
		const root = vscode.workspace.workspaceFolders?.[0]?.uri;

		problems.clear();

		if (root === undefined) {
			return;
		}

		const runs = runsIn(root.path);
		let code: Map<string, string[]> | undefined;
		let count = 0;

		for (const file of policyFilesIn(root.path)) {
			const text = readText(file);
			const found = unconfirmed(parsePolicy(text), runs);

			if (found.length > 0) {
				code ??= await codeIn(root);

				const baseline = [
					baselinePath(),
					localOf(baselinePath())
				].map((path) => readText(`${root.path}/${path}`)).find((each) => each !== "");
				const dependencies = dependenciesOf((JSON.parse(baseline ?? "{}") as { "consumer"?: Record<string, WsConsumer> }).consumer);
				const starts = whenOffsets(text);
				const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
				const can = code;

				count += found.length;
				problems.set(document.uri, found.map(({ rule, index, "runs": kept }) => {
					const at = document.positionAt(starts[index] ?? 0);
					const callers = callersOf(rule, can);
					const problem = new vscode.Diagnostic(new vscode.Range(at, at.translate(0, 6)), sayUnconfirmed(kept, callers, callersOf(rule, dependencies)), vscode.DiagnosticSeverity.Information);

					problem.source = "capabilities";
					problem.code = index;
					problem.relatedInformation = callers.slice(0, 20).map((caller) => new vscode.DiagnosticRelatedInformation(new vscode.Location(vscode.Uri.joinPath(root, caller), new vscode.Position(0, 0)), `can make the call: ${(can.get(caller) ?? []).filter((capability) => holdsOf(rule.when, rule.then, capability) !== false).join(", ")}`));

					return problem;
				}));
			}
		}

		span.end({ "count": count, "runs": runs.length });
	};

	let checking = Promise.resolve();
	let settling: ReturnType<typeof setTimeout> | undefined;
	// (once the files settle: a run kept, or a policy saved, changes several at once)
	const recheck = (): void => {
		clearTimeout(settling);
		settling = setTimeout(function() {
			checking = checking.then(check).catch((error: unknown) => {
				parent.warn("which allow rules runs have used couldn't be said", {
					"error": failureText(error)
				});
			});
		}, SETTLE_MS);
	};

	vscode.languages.registerCodeActionsProvider({ "pattern": "**/.silo/{policy.json,policy/*.json}" }, {
		"provideCodeActions": (document, _range, context) => context.diagnostics.filter((problem) => problem.source === "capabilities").map((problem) => {
			const action = new vscode.CodeAction("Take this rule out", vscode.CodeActionKind.QuickFix);
			const policy = parsePolicy(document.getText());

			action.diagnostics = [problem];
			action.edit = new vscode.WorkspaceEdit();
			action.edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), JSON.stringify({
				...policy,
				"rules": policy.rules.filter((_, index) => index !== problem.code)
			}, undefined, "\t") + "\n");

			return action;
		})
	}, {
		"providedCodeActionKinds": [vscode.CodeActionKind.QuickFix]
	});

	for (const pattern of ["**/.silo/{runs,local/raw,local/runs}/*.jsonl", "**/.silo/{policy.json,policy/*.json}"]) {
		const watcher = vscode.workspace.createFileSystemWatcher(pattern);

		watcher.onDidCreate(recheck);
		watcher.onDidChange(recheck);
		watcher.onDidDelete(recheck);
	}

	recheck();
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { EMPTY_POLICY, withRule } = await import("@brianjenkins94/util/silo/policy");
	const policy = withRule(withRule(EMPTY_POLICY, "fs:write", "/workspace/out.txt", "allow", "2026-12-01T00:00:00.000Z"), "fs:read", "/workspace/in.txt", "allow", "2026-12-01T00:00:00.000Z");
	const run = (endedAt: string, effects: RunEnvelope["effects"] = []): RunEnvelope => ({
		"type": "run",
		"id": endedAt,
		"title": "node main.ts",
		"entry": "main.ts",
		"cwd": "",
		"startedAt": endedAt,
		"endedAt": endedAt,
		"exit": 0,
		"user": "ada",
		"environment": {
			"runtime": "tsval",
			"engine": "tsval",
			"os": "windows",
			"cores": 1,
			"name": "default"
		},
		"files": {},
		"effects": effects
	});
	const quiet = [1, 2, 3, 4, 5].map((day) => run(`2026-12-0${String(day + 1)}T00:00:00.000Z`));
	const wrote = run("2026-12-07T00:00:00.000Z", [
		{
			"capability": "fs:write",
			"resource": "/workspace/out.txt",
			"how": "made",
			"calls": 1,
			"decided": "policy"
		}
	]);
	const rules = (runs: RunEnvelope[]): string[] => unconfirmed(policy, runs).map(({ rule }) => JSON.stringify(rule.when));

	// A rule is unconfirmed only once enough runs have been kept since it was added, and none made a call it covers.
	assert.equal(rules(quiet.slice(0, 4)).length, 0);
	assert.equal(rules(quiet).length, 2);
	assert.equal(rules([...quiet, wrote]).length, 1);
	assert.equal(rules([...quiet, wrote])[0].includes("fs:read"), true);

	// A call it covers that was skipped or denied doesn't confirm it: the rule allowed nothing.
	assert.equal(rules([
		...quiet,
		run("2026-12-07T00:00:00.000Z", [
			{
				"capability": "fs:write",
				"resource": "/workspace/out.txt",
				"how": "skipped",
				"calls": 1,
				"decided": "policy"
			}
		])
	]).length, 2);

	// What could make the call: the files whose capabilities the rule's could be.
	assert.deepEqual(callersOf(policy.rules.find((rule) => JSON.stringify(rule.when).includes("fs:write")), new Map([
		[
			"main.ts",
			["fs:write"]
		],
		[
			"read.ts",
			["fs:read"]
		],
		[
			"fetch.ts",
			["net"]
		]
	])), ["main.ts"]);
}
