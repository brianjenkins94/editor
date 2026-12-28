import type { Hub } from "@brianjenkins94/hub";
import type * as vscodeApi from "vscode";
import type { PreviewSaid } from "../../shared/page-tap";
import type { NodeRunner } from "../programs/node-runner";
import { PREVIEW_SAID, PREVIEW_WINDOW } from "../../shared/page-tap";

// (each place a stack names, the innermost first, 1-based as it's written)
function framesOf(stack = ""): { "url": string; "line": number; "column": number }[] {
	return [
		...stack.matchAll(/(https?:\/\/[^\s()]+):(\d+):(\d+)/gu)
	].map(([, url, line, column]) => ({
		"url": url,
		"line": Number(line),
		"column": Number(column)
	}));
}

// What a preview's page said, for a person: each window's in an Output channel of its own, and an error nothing handled in
// Problems, on the line of the workspace's code that threw it, until the page goes or the file is saved (F-140).
export function installPreviewReports(vscode: typeof vscodeApi, runner: Pick<NodeRunner, "placeOf">, hub: Hub): void {
	const channels = new Map<string, vscodeApi.LogOutputChannel>();
	const problems = vscode.languages.createDiagnosticCollection("preview");
	// (each window's errors, by file)
	const found = new Map<string, Map<string, vscodeApi.Diagnostic[]>>();

	const channelOf = (window: string): vscodeApi.LogOutputChannel => {
		const name = window.slice(PREVIEW_WINDOW.length).replace(/~1$/u, "");
		const channel = channels.get(window) ?? vscode.window.createOutputChannel(`Preview :${name}`, { "log": true });

		channels.set(window, channel);

		return channel;
	};

	const show = (path: string): void => {
		problems.set(vscode.Uri.file(path), [
			...found.values()
		].flatMap((files) => files.get(path) ?? []));
	};

	vscode.workspace.onDidSaveTextDocument(function({ uri }) {
		for (const files of found.values()) {
			files.delete(uri.path);
		}

		problems.delete(uri);
	});

	hub.subscribe(PREVIEW_SAID, function(data) {
		const { window, said } = data as PreviewSaid;

		if (said === undefined) {
			const went = found.get(window) ?? new Map<string, vscodeApi.Diagnostic[]>();

			found.delete(window);

			for (const path of went.keys()) {
				show(path);
			}

			return;
		}

		const { url, line, column, stack } = said.uncaught ?? {};
		const place = [
			...url === undefined || url === ""
				? []
				: [
						{ "url": url, "line": line, "column": column }
					],
			...framesOf(stack)
		].map((at) => runner.placeOf(at.url, at.line, at.column)).find((at) => at !== undefined);

		channelOf(window)[said.level](`${said.frame === undefined
			? ""
			: `[${said.frame}] `}${said.message}${place === undefined
			? ""
			: ` (${place.path}:${String(place.line + 1)}:${String(place.column + 1)})`}`);

		if (place !== undefined) {
			const at = new vscode.Position(place.line, place.column);
			const problem = new vscode.Diagnostic(new vscode.Range(at, at), said.message, vscode.DiagnosticSeverity.Error);
			const files = found.get(window) ?? new Map<string, vscodeApi.Diagnostic[]>();
			const known = files.get(place.path) ?? [];

			problem.source = `Preview :${window.slice(PREVIEW_WINDOW.length).replace(/~\d+$/u, "")}`;

			// (one an event throws each time it comes is one problem)
			if (!known.some((each) => each.message === problem.message && each.range.start.isEqual(at))) {
				files.set(place.path, [...known, problem]);
				found.set(window, files);
				show(place.path);
			}
		}
	});
}
