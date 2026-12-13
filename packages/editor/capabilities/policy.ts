import type { Disposition, Policy, Rule } from "@brianjenkins94/util/silo/policy";
import type * as vscodeApi from "vscode";
import { isEntry } from "@brianjenkins94/util/env";
import { userSlug } from "@brianjenkins94/util/silo/evidence";
import { policyPath, userPolicyPath } from "@brianjenkins94/util/silo/layout";
import { EMPTY_POLICY, parsePolicy, withRule } from "@brianjenkins94/util/silo/policy";
import { fs } from "@zenfs/core";
import { readText } from "../workbench/runs";

// (a policy file of the workspace's, empty where there's none)
function policyIn(file: string): Policy {
	const text = readText(file);

	return text === ""
		? { ...EMPTY_POLICY }
		: parsePolicy(text);
}

// The person's own policy file, .silo/policy/<user>.json, by who git says they are, from the workspace's root.
function mine(root: string): string {
	return userPolicyPath(userSlug(readText(`${root}/.git/config`)) ?? "local");
}

function mineIn(root: string): string {
	return `${root}/${mine(root)}`;
}

function written(file: string, policy: Policy): void {
	fs.mkdirSync(file.slice(0, file.lastIndexOf("/")), { "recursive": true });
	// (as JSON's written here, and linted: two spaces)
	fs.writeFileSync(file, JSON.stringify(policy, undefined, 2) + "\n");
}

// git's commands that only read the repository, started unasked: backlog check lists what git tracks. One that writes
// (commit, reset, push) still asks, as git changes files and reaches remotes past the gate's own fs and net, and so does
// one given --output, which writes a file.
const GIT_READS = [
	"ls-files",
	"status",
	"log",
	"diff",
	"show",
	"rev-parse",
	"blame"
];

// The editor's own rules, under the person's and the shared, so either file decides first.
export const DEFAULTS: Rule[] = [
	{
		"when": {
			"logicalType_id": "all",
			"predicates": [
				{ "target_id": "capability", "operator_id": "is", "argument": "exec" },
				{
					"logicalType_id": "any",
					"predicates": [
						{
							"target_id": "resource",
							"operator_id": "is_any_of",
							"argument": GIT_READS.map((command) => `git ${command}`)
						},
						...GIT_READS.map((command) => ({ "target_id": "resource", "operator_id": "starts_with", "argument": `git ${command} ` }))
					]
				},
				{
					"logicalType_id": "none",
					"predicates": [
						{ "target_id": "resource", "operator_id": "contains", "argument": "--output" }
					]
				}
			]
		},
		"then": [
			{ "action_id": "allow" }
		]
	}
];

// The policy a run's calls are decided by (F-58): the person's own rules, then the shared ones (.silo/policy.json), then
// the editor's, the first that decides a call deciding it.
export function policyOf(root: string): Policy {
	const shared = policyIn(`${root}/${policyPath()}`);

	return {
		"version": shared.version,
		"rules": [
			...policyIn(mineIn(root)).rules,
			...shared.rules,
			...DEFAULTS
		]
	};
}

// An answer kept always: a rule in the person's own policy file, never the shared one, which people write themselves.
export function keepAlways(root: string, capability: string, resource: string, disposition: Disposition): void {
	const file = mineIn(root);

	written(file, withRule(policyIn(file), capability, resource, disposition, new Date().toISOString()));
}

export interface PolicyFiles { "mine": { "file": string; "rules": Rule[] }; "shared": { "file": string; "rules": Rule[] }; "defaults": Rule[] }

// The policy files apart, each with its path in the workspace, for saying whose rule decides a call (F-63), and the
// editor's rules under them.
export function policyFiles(root: string): PolicyFiles {
	return {
		"defaults": DEFAULTS,
		"mine": {
			"file": mine(root),
			"rules": policyIn(mineIn(root)).rules
		},
		"shared": {
			"file": policyPath(),
			"rules": policyIn(`${root}/${policyPath()}`).rules
		}
	};
}

const sameRule = (left: Rule, right: Rule): boolean => JSON.stringify([left.when, left.then]) === JSON.stringify([right.when, right.then]);

// A rule made or taken out in the person's own policy file: `previous`, if it's theirs, replaced in its place by `rule`,
// or with none of theirs, `rule` first, so it decides before the rest; with no `rule`, `previous` taken out.
export function replaceRule(root: string, previous: Rule | undefined, rule: Rule | undefined): void {
	const file = mineIn(root);
	const policy = policyIn(file);
	const at = previous === undefined
		? -1
		: policy.rules.findIndex((each) => sameRule(each, previous));
	const made = rule === undefined
		? []
		: [
				{
					...rule,
					"added": new Date().toISOString()
				}
			];

	written(file, {
		"version": policy.version,
		"rules": at === -1
			? [
					...made,
					...policy.rules
				]
			: policy.rules.toSpliced(at, 1, ...made)
	});
}

// The policy a file's runs are decided by, as `editor.capability.policy` answers it: for the capability findings, which
// say how a run decides each call (F-61), from an extension that reads the disk only through the workbench.
// `editor.capability.policyFiles` and `editor.capability.replaceRule` read and write them apart, for the rules made at a
// call (F-63).
export function installPolicy(vscode: typeof vscodeApi): void {
	const rootOf = (file: string): string => vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file))?.uri.path ?? "/";

	vscode.commands.registerCommand("editor.capability.policy", function(file: string) {
		return policyOf(rootOf(file));
	});
	vscode.commands.registerCommand("editor.capability.policyFiles", function(file: string) {
		return policyFiles(rootOf(file));
	});
	vscode.commands.registerCommand("editor.capability.replaceRule", function(file: string, previous: Rule | undefined, rule: Rule | undefined) {
		replaceRule(rootOf(file), previous ?? undefined, rule ?? undefined);
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { effectiveDisposition } = await import("@brianjenkins94/util/silo/policy");

	// A workspace with no policy files of its own: git's reads go on unasked, and the rest of git stops and asks.
	const decided = (line: string) => effectiveDisposition(policyOf("/nowhere"), "exec", line, true);

	assert.deepEqual([
		"git ls-files",
		"git log --oneline -1",
		"git push origin main",
		"git diff --output=out.patch",
		"git ls-filesystem"
	].map(decided), [
		"allow",
		"allow",
		"review",
		"review",
		"review"
	]);
}
