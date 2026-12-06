import type { AskEvent, CapabilityChoice, DecideRequest } from "@brianjenkins94/editor-api";
import type { Logger } from "@brianjenkins94/util/logger";
import type { Rule } from "@brianjenkins94/util/silo/policy";
import type * as vscodeApi from "vscode";
import { problemOf, ruleMatches } from "@brianjenkins94/util/silo/policy";
import { keepAlways, policyOf, replaceRule } from "./policy";

type Lasts = "call" | "run" | "always" | "rule";

// (a rule made at the stop, F-63: how it decides the call, which it has to cover)
function ruled(rule: Rule | undefined, ask: AskEvent): "allow" | "skip" | "deny" {
	if (rule === undefined) {
		throw new Error("A rule answer needs its rule.");
	}

	const problem = problemOf(rule);

	if (problem !== undefined) {
		throw new Error(problem);
	}

	if (!ruleMatches(rule, { "capability": ask.capability, "resource": ask.resource, "trigger": "you" })) {
		throw new Error("That rule doesn't cover this call.");
	}

	const decision = rule.then.map((action) => action.action_id).find((id) => id === "allow" || id === "skip" || id === "deny");

	if (decision === undefined) {
		throw new Error("That rule doesn't allow, skip or deny the call.");
	}

	return decision;
}

// What an answer at a call's stop says (D-16): how the call goes, and for how long, this call, the rest of the run, or
// always, or by a rule made there (F-63), kept as always is. A result given in the call's place comes with the Margin's
// mocks.
function answerOf(choice: CapabilityChoice, ask: AskEvent, rule?: Rule): { "verdict": "allow" | "skip" | "deny"; "lasts": Lasts } {
	if (choice === "give-once") {
		throw new Error("Not yet implemented.");
	}

	if (choice === "rule") {
		return {
			"verdict": ruled(rule, ask),
			"lasts": "rule"
		};
	}

	const [verdict, lasts] = choice.split("-") as ["allow" | "skip" | "deny", string | undefined];

	return {
		"verdict": verdict,
		"lasts": lasts === "run" || lasts === "always"
			? lasts
			: "call"
	};
}

// (how it was decided, as the run keeps an effect: an exception to the policy, allowed once or always, or refused)
function decidedOf(verdict: string, lasts: string): DecideRequest["decided"] {
	if (verdict !== "allow") {
		return "refused";
	}

	return lasts === "always" || lasts === "rule"
		? "always"
		: "once";
}

// The Margin's answers at a call's stop, as `editor.capability.decide` takes them (F-58): one for the rest of the run is a
// rule the session keeps until it ends, about every call of the capability, and one kept always is a rule in the
// person's policy file. Either is the run's policy from then on, which the session's `decide` request hands it.
export function installDecide(vscode: typeof vscodeApi, parent: Logger): void {
	const sessions = new Map<string, vscodeApi.DebugSession>();
	const asks = new Map<string, AskEvent>();
	const runRules = new Map<string, Rule[]>();

	vscode.commands.registerCommand("editor.capability.decide", async function(id: string, choice: CapabilityChoice, rule?: Rule) {
		using span = parent.span("editor.capabilities.decide.decide", {
			"choice": choice
		});
		const session = sessions.get(id);
		const ask = asks.get(id);

		if (session === undefined || ask === undefined) {
			throw new Error("That run isn't stopped at a call.");
		}

		const { verdict, lasts } = answerOf(choice, ask, rule ?? undefined);
		const root = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(ask.file))?.uri.path ?? "/";

		if (lasts === "run") {
			runRules.set(session.id, [
				...runRules.get(session.id) ?? [],
				{
					"when": {
						"logicalType_id": "all",
						"predicates": [
							{ "target_id": "capability", "operator_id": "is", "argument": ask.capability }
						]
					},
					"then": [
						{ "action_id": verdict }
					]
				}
			]);
		} else if (lasts === "always") {
			keepAlways(root, ask.capability, ask.resource, verdict);
		} else if (lasts === "rule") {
			replaceRule(root, undefined, rule);
		}

		const policy = policyOf(root);

		asks.delete(session.id);
		span.info("decided", { "capability": ask.capability, "verdict": verdict, "lasts": lasts });
		await session.customRequest("decide", {
			"verdict": verdict,
			...lasts === "call"
				? {}
				: {
						"policy": {
							...policy,
							"rules": [
								...runRules.get(session.id) ?? [],
								...policy.rules
							]
						}
					},
			"decided": decidedOf(verdict, lasts)
		} satisfies DecideRequest);
	});
	vscode.debug.onDidStartDebugSession(function(session) {
		sessions.set(session.id, session);
	});
	vscode.debug.onDidReceiveDebugSessionCustomEvent(function({ session, event, body }) {
		if (event === "ask") {
			asks.set(session.id, body as AskEvent);
		}
	});
	vscode.debug.onDidTerminateDebugSession(function(session) {
		sessions.delete(session.id);
		asks.delete(session.id);
		runRules.delete(session.id);
	});
}
