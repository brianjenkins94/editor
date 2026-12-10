import type { Rule } from "@brianjenkins94/util/silo/policy";
import type { PolicyFiles } from "./decisions";
import { EMPTY_POLICY, given } from "@brianjenkins94/util/silo/policy";
import * as vscode from "vscode";
import { LANGUAGES } from "./findings";
import { joinCommandLine } from "./rules";

// A command line's arguments as a shell splits them: by spaces, but for what's quoted.
export function splitCommandLine(line: string): string[] {
	return [
		...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/gu)
	].map((match) => match[1] ?? match[2] ?? match[3]);
}

// The arguments a program is given on every run it isn't given its own (F-63): a rule in the person's own policy, made
// from a line that reads process.argv, its lightbulb's "Give the program its arguments…". Nothing typed takes it out.
export function installArguments(context: vscode.ExtensionContext): void {
	context.subscriptions.push(
		vscode.commands.registerCommand("capabilities.giveArguments", async function(file: string) {
			const program = vscode.workspace.asRelativePath(vscode.Uri.file(file), false);
			const files = await vscode.commands.executeCommand<PolicyFiles>("editor.capability.policyFiles", file);
			const previous = given({ ...EMPTY_POLICY, "rules": files.mine.rules }, { "program": program }, "process.argv");
			const typed = await vscode.window.showInputBox({
				"title": `${program}'s arguments, on every run`,
				"prompt": "As on a command line. Nothing takes the rule out",
				"value": previous === undefined
					? ""
					: joinCommandLine((previous.values[0] ?? []) as unknown[])
			});

			if (typed === undefined) {
				return;
			}

			const args = splitCommandLine(typed);
			const rule: Rule | undefined = args.length === 0
				? undefined
				: {
						"when": {
							"logicalType_id": "all",
							"predicates": [
								{ "target_id": "program", "operator_id": "is", "argument": program }
							]
						},
						"then": [
							{ "action_id": "give", "target_id": "process.argv", "argument": [args] }
						]
					};

			await vscode.commands.executeCommand("editor.capability.replaceRule", file, previous?.rule, rule);
		}),
		vscode.languages.registerCodeActionsProvider([
			...LANGUAGES
		].map((language) => ({ "language": language, "scheme": "file" })), {
			"provideCodeActions": function(document, range) {
				if (!document.lineAt(range.start.line).text.includes("process.argv")) {
					return [];
				}

				const action = new vscode.CodeAction("Give the program its arguments, on every run…", vscode.CodeActionKind.QuickFix);

				action.command = {
					"title": action.title,
					"command": "capabilities.giveArguments",
					"arguments": [document.uri.path]
				};

				return [action];
			}
		}, { "providedCodeActionKinds": [vscode.CodeActionKind.QuickFix] })
	);
}
