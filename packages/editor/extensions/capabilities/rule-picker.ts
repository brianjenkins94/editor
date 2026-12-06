import type { Rule } from "@brianjenkins94/util/silo/policy";
import * as vscode from "vscode";
import { scopesOf } from "./rules";

const ACTIONS = [
	{ "label": "Allow", "description": "Let it run, for real", "action": "allow" },
	{ "label": "Skip", "description": "Don't make it: the run goes on as if it did nothing", "action": "skip" },
	{ "label": "Deny", "description": "Fail it, as a refused call does (EACCES)", "action": "deny" }
];

// A rule about a call, as the person makes it (F-63): what it covers, from just what the call reaches to every call of
// its kind, then what happens.
export async function pickRule(capability: string, resource?: string): Promise<Rule | undefined> {
	const about = resource === undefined
		? capability
		: `${capability} on ${resource}`;
	const scope = await vscode.window.showQuickPick(scopesOf(capability, resource).map((each) => ({ ...each })), {
		"title": `A rule about ${about}`,
		"placeHolder": "What should it cover?"
	});

	if (scope === undefined) {
		return undefined;
	}

	const what = await vscode.window.showQuickPick(ACTIONS.map((each) => ({ ...each })), {
		"title": scope.label,
		"placeHolder": "What should happen?"
	});

	return what === undefined
		? undefined
		: {
				"when": scope.when,
				"then": [
					{ "action_id": what.action }
				]
			};
}
