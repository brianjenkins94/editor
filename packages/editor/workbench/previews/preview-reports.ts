import type { Hub } from "@brianjenkins94/hub";
import type * as vscodeApi from "vscode";
import type { FailedChoice, PreviewFailed, PreviewSaid } from "../../shared/page-tap";
import type { NodeRunner } from "../programs/node-runner";
import { createRpcClient } from "@brianjenkins94/hub";
import { PREVIEW_FAILED, PREVIEW_SAID, PREVIEW_WINDOW } from "../../shared/page-tap";

// (a day: as long as the person takes)
const ASKING = { "timeoutMs": 86_400_000 };

// (a request the page asked for just before is told of a moment after what came of it)
const SETTLES = 250;

// (a test's page is its test's to say)
const OF_A_TEST = `${PREVIEW_WINDOW}0~`;

const portOf = (window: string): string => window.slice(PREVIEW_WINDOW.length).replace(/~\d+$/u, "");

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
// Problems, on the line of the workspace's code that threw it, until the page goes or the file is saved. The first since its
// page loaded is on its window too, with what its server refused it, as what's thrown for that seldom names it (F-140).
export function installPreviewReports(vscode: typeof vscodeApi, runner: Pick<NodeRunner, "placeOf">, hub: Hub): void {
	const channels = new Map<string, vscodeApi.LogOutputChannel>();
	const problems = vscode.languages.createDiagnosticCollection("preview");
	// (each window's errors, by file)
	const found = new Map<string, Map<string, vscodeApi.Diagnostic[]>>();
	const rpc = createRpcClient(hub);
	const refused = new Map<string, Set<string>>();
	// (each window whose page has failed since it loaded, by its first failure)
	const failed = new Map<string, { "message": string }>();
	// (each port's module that didn't compile, as its server says it: the page hears only that a script didn't load)
	const broken = new Map<string, string>();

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

	const tellFailed = async (window: string, message: string, place?: { "path": string; "line": number; "column": number }): Promise<void> => {
		if (failed.has(window) || window.startsWith(OF_A_TEST)) {
			return;
		}

		const failure = { "message": message };

		failed.set(window, failure);
		await new Promise((resolve) => {
			setTimeout(resolve, SETTLES);
		});

		// (its page went meanwhile)
		if (failed.get(window) !== failure) {
			return;
		}

		const why = broken.get(portOf(window));
		const [, file, line, column] = /^([^:]+):(\d+):(\d+): /u.exec(why ?? "") ?? [];
		const at = file === undefined
			? place
			: { "path": `${vscode.workspace.workspaceFolders?.[0]?.uri.path}/${file}`, "line": Number(line) - 1, "column": Number(column) - 1 };
		const requests = why === undefined
			? [...refused.get(window) ?? []].slice(0, 3)
			: [];
		const chosen = await rpc.request(PREVIEW_FAILED, {
			"window": window,
			"label": [
				...requests,
				(why ?? message).replace(/^Uncaught (?:\(in promise\) )?/u, "")
			].join(" · "),
			"place": at === undefined
				? undefined
				: `${at.path.slice(at.path.lastIndexOf("/") + 1)}:${String(at.line + 1)}`
		} satisfies PreviewFailed, ASKING) as FailedChoice | undefined;

		if (chosen === "console") {
			channelOf(window).show(true);
		} else if (chosen === "open") {
			const position = new vscode.Position(at.line, at.column);

			await vscode.window.showTextDocument(vscode.Uri.file(at.path), { "selection": new vscode.Range(position, position) });
		}
	};

	hub.subscribe("preview.hmr.*", function(data, { subject }) {
		const { type, message } = data as { "type"?: string; "message"?: string };
		const port = subject.slice(subject.lastIndexOf(".") + 1);

		if (type === "error") {
			broken.set(port, message);
		} else {
			// (a save: what's still broken is said again as it's asked for)
			broken.delete(port);
		}
	});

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
			refused.delete(window);
			failed.delete(window);
			broken.delete(portOf(window));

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

		if (said.refused === true) {
			refused.set(window, (refused.get(window) ?? new Set()).add(said.message));
		}

		if (said.uncaught !== undefined) {
			void tellFailed(window, said.message, place);
		}

		if (place !== undefined) {
			const at = new vscode.Position(place.line, place.column);
			const problem = new vscode.Diagnostic(new vscode.Range(at, at), said.message, vscode.DiagnosticSeverity.Error);
			const files = found.get(window) ?? new Map<string, vscodeApi.Diagnostic[]>();
			const known = files.get(place.path) ?? [];

			problem.source = `Preview :${portOf(window)}`;

			// (one an event throws each time it comes is one problem)
			if (!known.some((each) => each.message === problem.message && each.range.start.isEqual(at))) {
				files.set(place.path, [...known, problem]);
				found.set(window, files);
				show(place.path);
			}
		}
	});
}
