import type { AskEvent, CapabilityChoice, DecideRequest } from "@brianjenkins94/editor-api";
import type { Logger } from "@brianjenkins94/util/logger";
import type { Rule } from "@brianjenkins94/util/silo/policy";
import type * as vscodeApi from "vscode";
import { keepAlways, policyOf } from "./policy";

// What an answer at a call's stop says (D-16): how the call goes, and for how long, this call, the rest of the run, or
// always. A rule made there and a result given in the call's place come with the rule editor and the Margin's mocks.
function answerOf(choice: CapabilityChoice): { "verdict": "allow" | "skip" | "deny"; "lasts": "call" | "run" | "always" } {
	if (choice === "rule" || choice === "give-once") {
		throw new Error("Not yet implemented.");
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

	return lasts === "always"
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

	vscode.commands.registerCommand("editor.capability.decide", async function(id: string, choice: CapabilityChoice) {
		using span = parent.span("editor.capabilities.decide.decide", {
			"choice": choice
		});
		const session = sessions.get(id);
		const ask = asks.get(id);

		if (session === undefined || ask === undefined) {
			throw new Error("That run isn't stopped at a call.");
		}

		const { verdict, lasts } = answerOf(choice);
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
