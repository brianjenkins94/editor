import type { Disposition, Policy } from "@brianjenkins94/util/silo/policy";
import type * as vscodeApi from "vscode";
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

// The person's own policy file, .silo/policy/<user>.json, by who git says they are.
function mineIn(root: string): string {
	return `${root}/${userPolicyPath(userSlug(readText(`${root}/.git/config`)) ?? "local")}`;
}

// The policy a run's calls are decided by (F-58): the person's own rules, then the shared ones (.silo/policy.json), the
// first that decides a call deciding it.
export function policyOf(root: string): Policy {
	const shared = policyIn(`${root}/${policyPath()}`);

	return {
		"version": shared.version,
		"rules": [
			...policyIn(mineIn(root)).rules,
			...shared.rules
		]
	};
}

// An answer kept always: a rule in the person's own policy file, never the shared one, which people write themselves.
export function keepAlways(root: string, capability: string, resource: string, disposition: Disposition): void {
	const file = mineIn(root);

	fs.mkdirSync(file.slice(0, file.lastIndexOf("/")), { "recursive": true });
	fs.writeFileSync(file, JSON.stringify(withRule(policyIn(file), capability, resource, disposition, new Date().toISOString()), undefined, "\t") + "\n");
}

// The policy a file's runs are decided by, as `editor.capability.policy` answers it: for the capability findings, which
// say how a run decides each call (F-61), from an extension that reads the disk only through the workbench.
export function installPolicy(vscode: typeof vscodeApi): void {
	vscode.commands.registerCommand("editor.capability.policy", function(file: string) {
		return policyOf(vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file))?.uri.path ?? "/");
	});
}
