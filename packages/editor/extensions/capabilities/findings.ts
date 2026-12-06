import type { Logger } from "@brianjenkins94/util/logger";
import type { Effective, Policy } from "@brianjenkins94/util/silo/policy";
import type { Finding } from "./engine";
import { effectiveDisposition, isDangerous, ruleFor } from "@brianjenkins94/util/silo/policy";
import * as vscode from "vscode";

export const LANGUAGES = new Set([
	"typescript",
	"typescriptreact",
	"javascript",
	"javascriptreact"
]);
export const POLICY_FILES = "**/.silo/{policy.json,policy/*.json}";
const SETTLE_MS = 300;
const SHOWN_MS = 1000;
const AGAIN_MS = 1000;
const AGAIN = 30;

interface Answer {
	"ready"?: boolean;
	"pending"?: boolean;
	"findings"?: Finding[];
}

interface Placed { "finding": Finding; "range": vscode.Range }

interface Decision { "effective": Effective; "ruled": boolean; "gated": boolean }

// (what a run's gate stops at: a program's files, so far; the network and commands aren't gated yet, F-58)
const GATED = new Set(["fs:read", "fs:write"]);

const SAID: Record<Effective, string> = {
	"allow": "Allowed",
	"deny": "Denied",
	"skip": "Skipped",
	"review": "Undecided"
};

// How a run of yours decides a call (F-58): by the first rule about it, or with none, a dangerous call stops and asks.
function decisionOf(policy: Policy, { capability, resource = "" }: Finding): Decision {
	return {
		"effective": effectiveDisposition(policy, capability, resource, isDangerous(capability), { "trigger": "you" }),
		"ruled": ruleFor(policy, { "capability": capability, "resource": resource, "trigger": "you" }) !== undefined,
		"gated": GATED.has(capability)
	};
}

function sayDecision({ effective, ruled, gated }: Decision): string {
	if (!gated) {
		return "A run makes it: these calls aren't gated yet";
	}

	if (!ruled) {
		return effective === "review"
			? "Undecided: a run stops here and asks"
			: "Allowed by default";
	}

	return `${SAID[effective]} by the policy`;
}

function severityOf({ effective, gated }: Decision, { dangerous }: Finding): vscode.DiagnosticSeverity {
	if (!gated) {
		return vscode.DiagnosticSeverity.Information;
	}

	if (effective === "review") {
		return dangerous
			? vscode.DiagnosticSeverity.Warning
			: vscode.DiagnosticSeverity.Hint;
	}

	return {
		"deny": vscode.DiagnosticSeverity.Error,
		"skip": vscode.DiagnosticSeverity.Information,
		"allow": vscode.DiagnosticSeverity.Hint
	}[effective];
}

function watchPolicy(changed: () => Promise<void>): vscode.Disposable[] {
	const watcher = vscode.workspace.createFileSystemWatcher(POLICY_FILES);
	const again = (): void => {
		void changed();
	};

	return [
		watcher,
		watcher.onDidCreate(again),
		watcher.onDidChange(again),
		watcher.onDidDelete(again)
	];
}

// Each call a file shown reaches a capability by, in the code and in Problems (F-61): what TypeScript's server finds
// (ts-plugin.js, `_capabilities.findings`), asked again as the file's edited, each with how a run decides it, by the
// policy the workbench reads (`editor.capability.policy`), shown again when a policy file changes.
export function publishFindings(context: vscode.ExtensionContext, log?: Logger): void {
	const collection = vscode.languages.createDiagnosticCollection("capabilities");
	const timers = new Map<string, ReturnType<typeof setTimeout>>();
	const placed = new Map<string, { "document": vscode.TextDocument; "found": Placed[] }>();

	const show = async (uri: string): Promise<void> => {
		const known = placed.get(uri);

		if (known === undefined) {
			return;
		}

		const policy = await vscode.commands.executeCommand<Policy>("editor.capability.policy", known.document.uri.path);

		if (placed.get(uri) !== known) {
			return;
		}

		collection.set(known.document.uri, known.found.map(({ finding, range }) => {
			const decision = decisionOf(policy, finding);
			const diagnostic = new vscode.Diagnostic(range, `${finding.message}. ${sayDecision(decision)}`, severityOf(decision, finding));

			diagnostic.source = "capabilities";

			return diagnostic;
		}));
	};

	const showAll = async (): Promise<void> => {
		await Promise.all([
			...placed.keys()
		].map(show));
	};

	const shown = (document: vscode.TextDocument): boolean => document.uri.scheme === "file" && LANGUAGES.has(document.languageId) && vscode.window.visibleTextEditors.some((editor) => editor.document === document);

	const asked = async (document: vscode.TextDocument, again: number): Promise<void> => {
		if (document.isClosed || !shown(document)) {
			return;
		}

		const { version } = document;
		const response = await Promise.resolve(vscode.commands.executeCommand<{ "body"?: Answer } | undefined>("typescript.tsserverRequest", "_capabilities.findings", { "file": document.uri })).catch(() => undefined);
		const answer = response?.body;

		if (document.isClosed || document.version !== version) {
			return;
		}

		if (answer?.ready === true && answer.findings !== undefined) {
			placed.set(document.uri.toString(), {
				"document": document,
				"found": answer.findings.map((finding) => ({
					"finding": finding,
					"range": new vscode.Range(document.positionAt(finding.start), document.positionAt(finding.end))
				}))
			});
			await show(document.uri.toString());
		}

		if ((answer?.ready !== true || answer.pending === true) && again < AGAIN) {
			schedule(document, AGAIN_MS, again + 1);
		}
	};

	const ask = async (document: vscode.TextDocument, again: number): Promise<void> => {
		const asking = async (): Promise<void> => asked(document, again);

		await (log === undefined
			? asking()
			: log.span("editor.extensions.capabilities.findings.ask", { "path": document.uri.path, "count": again }, asking));
	};

	function schedule(document: vscode.TextDocument, delay: number, again = 0): void {
		const key = document.uri.toString();

		clearTimeout(timers.get(key));
		timers.set(key, setTimeout(() => {
			timers.delete(key);
			void ask(document, again);
		}, delay));
	}

	const forget = (uri: vscode.Uri): void => {
		clearTimeout(timers.get(uri.toString()));
		timers.delete(uri.toString());
		placed.delete(uri.toString());
		collection.delete(uri);
	};

	const gone = vscode.workspace.createFileSystemWatcher("**/*", true, true, false);

	context.subscriptions.push(
		collection,
		...watchPolicy(showAll),
		vscode.window.onDidChangeVisibleTextEditors((editors) => {
			for (const { document } of editors) {
				if (shown(document) && !timers.has(document.uri.toString())) {
					schedule(document, SHOWN_MS);
				}
			}
		}),
		vscode.workspace.onDidChangeTextDocument((event) => {
			if (shown(event.document) && event.contentChanges.length > 0) {
				schedule(event.document, SETTLE_MS);
			}
		}),
		vscode.workspace.onDidCloseTextDocument((document) => {
			forget(document.uri);
		}),
		gone,
		gone.onDidDelete((uri) => {
			for (const each of [
				...placed.keys(),
				...timers.keys()
			]) {
				const known = vscode.Uri.parse(each);

				if (known.path === uri.path || known.path.startsWith(`${uri.path}/`)) {
					forget(known);
				}
			}
		}),
		{
			"dispose": () => {
				for (const timer of timers.values()) {
					clearTimeout(timer);
				}
			}
		}
	);

	for (const { document } of vscode.window.visibleTextEditors) {
		if (shown(document)) {
			schedule(document, SHOWN_MS);
		}
	}
}
