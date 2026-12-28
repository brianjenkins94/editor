import type { Disposition, Policy, Rule } from "@brianjenkins94/util/silo/policy";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { userSlug } from "@brianjenkins94/util/silo/evidence";
import * as files from "@brianjenkins94/util/silo/policy-files";

// Whose policy file is the person's own: who the workspace's git says they are.
function userOf(root: string): string {
	const config = `${root}/.git/config`;

	return (fs.existsSync(config)
		? userSlug(fs.readFileSync(config))
		: undefined) ?? "local";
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
const DEFAULTS: Rule[] = [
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
	return files.policyOf(root, userOf(root), DEFAULTS);
}

// The policy files apart, each with its path in the workspace, for saying whose rule decides a call (F-63), and the
// editor's rules under them.
export function policyFiles(root: string): ReturnType<typeof files.policyFiles> & { "defaults": Rule[] } {
	return {
		...files.policyFiles(root, userOf(root)),
		"defaults": DEFAULTS
	};
}

export function keepAlways(root: string, capability: string, resource: string, disposition: Disposition): void {
	files.keepAlways(root, userOf(root), capability, resource, disposition);
}

export function replaceRule(root: string, previous: Rule | undefined, rule: Rule | undefined): void {
	files.replaceRule(root, userOf(root), previous, rule);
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
