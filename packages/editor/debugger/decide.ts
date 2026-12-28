import type { AskEvent, CapabilityChoice, DecideRequest } from "@brianjenkins94/editor-api";
import type { Logger } from "@brianjenkins94/util/logger";
import type { Disposition, Rule } from "@brianjenkins94/util/silo/policy";
import type * as vscodeApi from "vscode";
import { problemOf, ruleMatches } from "@brianjenkins94/util/silo/policy";
import { keepAlways, policyFiles, policyOf, replaceRule } from "../run/policy";

type Lasts = "call" | "run" | "always" | "rule";

interface Answer { "verdict": DecideRequest["verdict"]; "value"?: unknown; "lasts": Lasts }

// (a rule made at the stop, F-63: how it decides the call, which it has to cover)
function ruled(rule: Rule | undefined, ask: AskEvent): Answer {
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

	const decision = rule.then.find(({ action_id, target_id }) => action_id === "allow" || action_id === "skip" || action_id === "deny" || (action_id === "give" && target_id === "result"));

	if (decision === undefined) {
		throw new Error("That rule doesn't allow, skip or deny the call, or give its result.");
	}

	return {
		"verdict": decision.action_id as DecideRequest["verdict"],
		"value": decision.argument,
		"lasts": "rule"
	};
}

// What an answer at a call's stop says (D-16): how the call goes, and for how long, this call, the rest of the run, or
// always, or by a rule made there (F-63), kept as always is. A value is given in the call's place just this once, or by a
// rule.
function answerOf(choice: CapabilityChoice, ask: AskEvent, rule: Rule | undefined, value: unknown): Answer {
	if (choice === "give-once") {
		if (value === undefined) {
			throw new Error("Giving a value needs the value.");
		}

		return {
			"verdict": "give",
			"value": value,
			"lasts": "call"
		};
	}

	if (choice === "rule") {
		return ruled(rule, ask);
	}

	const [verdict, lasts] = choice.split("-") as ["allow" | "skip" | "deny", string | undefined];

	return {
		"verdict": verdict,
		"lasts": lasts === "run" || lasts === "always"
			? lasts
			: "call"
	};
}

// (how it was decided, as the run keeps an effect: an exception to the policy, allowed or given once or always, or refused)
function decidedOf(verdict: string, lasts: string): DecideRequest["decided"] {
	if (verdict !== "allow" && verdict !== "give") {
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

	vscode.commands.registerCommand("editor.capability.decide", async function(id: string, choice: CapabilityChoice, rule?: Rule, given?: unknown) {
		using span = parent.span("editor.debugger.decide.decide", {
			"choice": choice
		});
		const session = sessions.get(id);
		const ask = asks.get(id);

		if (session === undefined || ask === undefined) {
			throw new Error("That run isn't stopped at a call.");
		}

		const { verdict, value, lasts } = answerOf(choice, ask, rule ?? undefined, given);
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
			keepAlways(root, ask.capability, ask.resource, verdict as Disposition);
		} else if (lasts === "rule") {
			replaceRule(root, undefined, rule);
		}

		const policy = policyOf(root);

		span.info("decided", { "capability": ask.capability, "verdict": verdict, "lasts": lasts });
		await session.customRequest("decide", {
			"verdict": verdict,
			"value": value,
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
		// (once the run has it: one it couldn't take is still asked, and the run's next ask isn't this one)
		if (asks.get(session.id) === ask) {
			asks.delete(session.id);
		}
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
