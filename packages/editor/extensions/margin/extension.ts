import type { AskEvent, CapabilityChoice } from "@brianjenkins94/editor-api";
import type { PaneAction, PaneContent, PaneItem, PaneMark } from "@brianjenkins94/editor-api/pane";
import type { Rule } from "@brianjenkins94/util/silo/policy";
import { refreshPane } from "@brianjenkins94/editor-api/pane";
import * as vscode from "vscode";
import { installBoxes } from "./boxes";
import { installCoverage } from "./coverage";
import { findValue } from "./find";
import { ordered } from "./posted";
import { endMarks, installValues, runsShown, valueItems, valuesState } from "./values";

const VIEW = "margin";

// A call a run is stopped at, and the session it's in.
interface Asking { "session": string; "ask": AskEvent }

function code(text: string): string {
	return `\`${text.replaceAll("`", "'")}\``;
}

// A call's stop, on its line (F-58): what it reaches and the answers, each for this call, by default, or for the rest of
// the run, or always.
function questionOf({ session, ask }: Asking): { "items": PaneItem[]; "marks": PaneMark[] } {
	const choice = (label: string, [once, run, always]: CapabilityChoice[], does: string): PaneAction => ({
		"title": label,
		"command": "margin.decide",
		"arguments": [session, once],
		"tooltip": `${does}: this call, and stop here again next time`,
		"more": [
			{
				"title": "this call",
				"command": "margin.decide",
				"arguments": [session, once],
				"tooltip": `${does}: this call`
			},
			{
				"title": "this run",
				"command": "margin.decide",
				"arguments": [session, run],
				"tooltip": `${does}: every ${ask.capability} call, until this run ends (kept nowhere)`
			},
			{
				"title": "always",
				"command": "margin.decide",
				"arguments": [session, always],
				"tooltip": `${does}: ${ask.capability} on ${ask.resource}, in your policy (.silo/policy/<you>.json)`
			}
		]
	});
	const item: PaneItem = {
		"id": "ask",
		"at": {
			"lines": [ask.line, ask.line]
		},
		"content": { "markdown": `${code(ask.callee)} ${code(`'${ask.resource}'`)} ${ask.capability}` },
		"tone": ask.dangerous
			? "warning"
			: "question",
		"actions": [
			choice("Allow", ["allow-once", "allow-run", "allow-always"], "Let it run, for real"),
			choice("Skip", ["skip", "skip-run", "skip-always"], "Don't make it: the run goes on as if it did nothing"),
			choice("Deny", ["deny", "deny-run", "deny-always"], "Fail it, as a denied call does (EACCES)"),
			{
				"title": "Give…",
				"command": "margin.give",
				"arguments": [session, ask.capability, ask.resource],
				"tooltip": "Don't make it: this call returns what you say"
			},
			{
				"title": "Rule…",
				"command": "margin.rule",
				"arguments": [session, ask.capability, ask.resource],
				"tooltip": "Make a rule that covers this call, its folder's or every one of its kind, in your policy (F-63)"
			}
		]
	};

	return {
		"items": [item],
		"marks": [
			{ "at": item.at, "kind": "stopped", "title": `Stopped: ${ask.callee} needs your answer` }
		]
	};
}

export function activate(context: vscode.ExtensionContext): void {
	installBoxes(context, installCoverage(context));

	// (each file's question, while a run's stopped at a call in it)
	const asks = new Map<string, Asking>();
	const redraw = (uri: string): void => {
		void refreshPane(vscode.commands, VIEW, uri);
	};

	const clear = (session: string): void => {
		for (const [uri, asking] of asks) {
			if (asking.session === session) {
				asks.delete(uri);
				redraw(uri);
			}
		}
	};

	// (once a question's answered it goes, and what's asked next, which may be here already, stays)
	const answering = async (session: string, answer: () => Promise<unknown>): Promise<void> => {
		const asked = [...asks].filter(([, asking]) => asking.session === session);

		await answer();

		for (const [uri, asking] of asked) {
			if (asks.get(uri) === asking) {
				asks.delete(uri);
				redraw(uri);
			}
		}
	};

	const order = ordered();

	installValues(context, undefined, redraw, clear, order);

	context.subscriptions.push(
		vscode.commands.registerCommand("margin.find", findValue),
		vscode.commands.registerCommand("margin.paneView", (uri: unknown): PaneContent | undefined => {
			if (typeof uri !== "string") {
				return undefined;
			}

			const asking = asks.get(uri);
			const question = asking === undefined
				? undefined
				: questionOf(asking);
			const text = vscode.workspace.textDocuments.find((document) => document.uri.toString() === uri)?.getText();
			const items = [
				...question?.items ?? [],
				...valueItems(uri, text)
			];
			const marks = [
				...question?.marks ?? [],
				...endMarks(uri)
			];
			const runs = runsShown(uri);

			return items.length === 0 && marks.length === 0 && runs.runs === undefined
				? undefined
				: { "items": items, "marks": marks, ...runs };
		}),
		vscode.commands.registerCommand("margin.state", async (file: string) => {
			const uri = vscode.Uri.file(file).toString();
			const text = vscode.workspace.textDocuments.find((document) => document.uri.toString() === uri)?.getText();

			return {
				"file": vscode.workspace.asRelativePath(vscode.Uri.parse(uri), false),
				...await valuesState(uri, text)
			};
		}),
		vscode.commands.registerCommand("margin.decide", async function(session: string, choice: CapabilityChoice) {
			await answering(session, async () => vscode.commands.executeCommand("editor.capability.decide", session, choice));
		}),
		vscode.commands.registerCommand("margin.give", async function(session: string, capability: string, resource: string) {
			const given = await vscode.commands.executeCommand<{ "value": unknown } | undefined>("capabilities.pickValue", capability, resource);

			if (given !== undefined) {
				await answering(session, async () => vscode.commands.executeCommand("editor.capability.decide", session, "give-once", undefined, given.value));
			}
		}),
		vscode.commands.registerCommand("margin.rule", async function(session: string, capability: string, resource: string) {
			const rule = await vscode.commands.executeCommand<Rule | undefined>("capabilities.pickRule", capability, resource);

			if (rule !== undefined) {
				await answering(session, async () => vscode.commands.executeCommand("editor.capability.decide", session, "rule", rule));
			}
		}),
		vscode.debug.onDidReceiveDebugSessionCustomEvent(function({ session, event, body }) {
			if (event === "ask") {
				const ask = body as AskEvent;
				const uri = vscode.Uri.file(ask.file).toString();

				order.once(session.id, ask.after, function() {
					clear(session.id);
					asks.set(uri, { "session": session.id, "ask": ask });
					redraw(uri);
				});
			}
		}),
		// (a run that goes on without an answer, or ends, takes its question with it)
		vscode.debug.onDidChangeActiveStackItem(function(item) {
			const { activeDebugSession } = vscode.debug;

			if (item === undefined && activeDebugSession !== undefined) {
				clear(activeDebugSession.id);
			}
		}),
		vscode.debug.onDidTerminateDebugSession(function(session) {
			clear(session.id);
		})
	);
}
