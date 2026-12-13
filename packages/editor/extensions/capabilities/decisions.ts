import type { Logger } from "@brianjenkins94/util/logger";
import type { Disposition, Effective, Rule } from "@brianjenkins94/util/silo/policy";
import type { Finding } from "./engine";
import { effectiveDisposition, EMPTY_POLICY, isDangerous, parsePolicy, ruleFor } from "@brianjenkins94/util/silo/policy";
import * as vscode from "vscode";
import { DECIDING, givenBy } from "../../capabilities/gate";
import { pickRule, pickValue } from "./rule-picker";
import { describeRule } from "./rules";

export const POLICY_FILES = "**/.silo/{policy.json,policy/*.json}";

// The policy files apart, as the workbench reads them (`editor.capability.policyFiles`): the person's own, and the shared,
// with the editor's rules under them.
export interface PolicyFiles { "mine": { "file": string; "rules": Rule[] }; "shared": { "file": string; "rules": Rule[] }; "defaults": Rule[] }

export interface Decision { "effective": Effective | "give"; "rule"?: Rule; "whose"?: "mine" | "shared" }

// How a run of yours decides a call (F-58), and by whose rule: the person's own first, then the shared; then the editor's,
// said as a default; with none, a dangerous call stops and asks.
export function decisionOf(files: PolicyFiles, { capability, resource = "" }: Pick<Finding, "capability" | "resource">): Decision {
	const subject = { "capability": capability, "resource": resource, "trigger": "you" };
	const policy = {
		...EMPTY_POLICY,
		"rules": [
			...files.mine.rules,
			...files.shared.rules,
			...files.defaults
		]
	};
	const ruleIn = (whose: "mine" | "shared"): Rule | undefined => ruleFor({ ...EMPTY_POLICY, "rules": files[whose].rules }, subject, DECIDING);
	const mine = ruleIn("mine");
	const shared = mine === undefined
		? ruleIn("shared")
		: undefined;
	const effective = givenBy(policy, subject) === undefined
		? effectiveDisposition(policy, capability, resource, isDangerous(capability), { "trigger": "you" })
		: "give";

	if (mine !== undefined) {
		return { "effective": effective, "rule": mine, "whose": "mine" };
	}

	return shared === undefined
		? { "effective": effective }
		: { "effective": effective, "rule": shared, "whose": "shared" };
}

const SAID: Record<Decision["effective"], string> = {
	"allow": "Allowed",
	"deny": "Denied",
	"skip": "Skipped",
	"give": "Given a value",
	"review": "Undecided"
};

export function sayDecision({ effective, rule, whose }: Decision): string {
	if (rule === undefined) {
		return effective === "review"
			? "Undecided: a run stops here and asks"
			: "Allowed by default";
	}

	return `${SAID[effective]} by ${whose === "mine"
		? "your rule"
		: "the shared policy"}: ${describeRule(rule)}`;
}

const VERBS: [Disposition, string][] = [
	["allow", "Allow"],
	["skip", "Skip"],
	["deny", "Deny"]
];

// What the lightbulb on a call offers: to decide what it reaches always, unless that's how it's decided now; to make a
// rule that covers more; and, for the rule that decides it, to take it out, if it's the person's own, or open it.
export function actionsFor(file: string, decision: Decision, { capability, resource }: Pick<Finding, "capability" | "resource">): vscode.Command[] {
	const { effective, rule, whose } = decision;
	const command = (title: string, id: string, ...args: unknown[]): vscode.Command => ({
		"title": title,
		"command": id,
		"arguments": [file, ...args]
	});

	return [
		...resource === undefined
			? []
			: VERBS.filter(([disposition]) => disposition !== effective).map(([disposition, verb]) => command(`${verb} ${capability} on ${resource}, always`, "capabilities.decide", capability, resource, disposition)),
		command("Make a rule for this call…", "capabilities.makeRule", capability, resource),
		...rule !== undefined && whose === "mine"
			? [
					command(`Take out your rule: ${describeRule(rule)}`, "capabilities.takeOut", rule)
				]
			: [],
		...rule === undefined
			? []
			: [
					command("Open the rule", "capabilities.openRules", whose, rule)
				]
	];
}

function whenOffsets(text: string): number[] {
	return [
		...text.matchAll(/"when"/gu)
	].map((match) => match.index);
}

const sameRule = (left: Rule, right: Rule): boolean => JSON.stringify([left.when, left.then]) === JSON.stringify([right.when, right.then]);

// The lightbulb's commands, each writing the person's own policy file through the workbench
// (`editor.capability.replaceRule`), and each rule's sentence above it in a policy file (F-63).
export function installDecisions(context: vscode.ExtensionContext, log?: Logger): void {
	const span = async (word: string, work: () => Promise<void>): Promise<void> => (log === undefined
		? work()
		: log.span(`editor.extensions.capabilities.decisions.${word}`, {}, work));
	const replace = async (file: string, previous: Rule | undefined, rule: Rule | undefined): Promise<void> => {
		await vscode.commands.executeCommand("editor.capability.replaceRule", file, previous ?? null, rule ?? null);
	};

	const rule = (capability: string, resource: string | undefined, disposition: Disposition): Rule => ({
		"when": {
			"logicalType_id": "all",
			"predicates": [
				{ "target_id": "capability", "operator_id": "is", "argument": capability },
				...resource === undefined
					? []
					: [
							{ "target_id": "resource", "operator_id": "is", "argument": resource }
						]
			]
		},
		"then": [
			{ "action_id": disposition }
		]
	});

	context.subscriptions.push(
		vscode.commands.registerCommand("capabilities.decide", async (file: string, capability: string, resource: string, disposition: Disposition) => {
			await span("decide", async () => {
				const files = await vscode.commands.executeCommand<PolicyFiles>("editor.capability.policyFiles", file);
				const made = rule(capability, resource, disposition);

				// (the person's rule about just this, changed in its place; a wider one stays, and this one goes before it)
				await replace(file, files.mine.rules.find((each) => JSON.stringify(each.when) === JSON.stringify(made.when)), made);
			});
		}),
		vscode.commands.registerCommand("capabilities.makeRule", async (file: string, capability: string, resource?: string) => {
			const made = await pickRule(capability, resource);

			if (made !== undefined) {
				await span("make", async () => replace(file, undefined, made));
			}
		}),
		vscode.commands.registerCommand("capabilities.pickRule", pickRule),
		vscode.commands.registerCommand("capabilities.pickValue", pickValue),
		vscode.commands.registerCommand("capabilities.takeOut", async (file: string, taken: Rule) => {
			await span("takeOut", async () => replace(file, taken, undefined));
		}),
		vscode.commands.registerCommand("capabilities.openRules", async (file: string, whose: "mine" | "shared", opened: Rule) => {
			await span("open", async () => {
				const files = await vscode.commands.executeCommand<PolicyFiles>("editor.capability.policyFiles", file);
				const root = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file))?.uri ?? vscode.Uri.file("/");
				const document = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(root, files[whose].file));
				const offset = whenOffsets(document.getText())[files[whose].rules.findIndex((each) => sameRule(each, opened))];
				const position = offset === undefined
					? undefined
					: document.positionAt(offset);

				await vscode.window.showTextDocument(document, position === undefined
					? {}
					: {
							"selection": new vscode.Range(position, position)
						});
			});
		}),
		vscode.languages.registerCodeLensProvider({ "pattern": POLICY_FILES }, {
			"provideCodeLenses": (document) => {
				const text = document.getText();
				const starts = whenOffsets(text);

				return parsePolicy(text).rules.flatMap((each, index) => (starts[index] === undefined
					? []
					: [
							new vscode.CodeLens(new vscode.Range(document.positionAt(starts[index]), document.positionAt(starts[index])), {
								"title": describeRule(each),
								"command": ""
							})
						]));
			}
		})
	);
}
