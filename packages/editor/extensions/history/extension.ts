import type { Logger, Span } from "@brianjenkins94/util/logger";
import type { WayIn } from "@brianjenkins94/util/silo/features";
import type { FileAnalysis } from "@brianjenkins94/util/silo/ts-analysis";
import { failureText } from "@brianjenkins94/editor-api/failures";
import { featuresOf, isSource, waysInManifest } from "@brianjenkins94/util/silo/features";
import { analysisOf } from "@brianjenkins94/util/silo/ts-analysis";
import * as vscode from "vscode";
import { reachView } from "./reach";
import { unrunView } from "./unrun";
import { workspaceView } from "./workspace";

const IDLE_MS = 1500;
const RETRY_MS = 2000;
const RETRIES = 30;
const LANGUAGES = new Set([
	"typescript",
	"typescriptreact",
	"javascript",
	"javascriptreact"
]);

interface ReadAnswer {
	"ready": boolean;
	"error"?: string;
	"files"?: Record<string, { "analysis": FileAnalysis; "revision": number }>;
	"paths"?: string[];
}

// The program as TypeScript's server reads it (ts-plugin.js, `_history.read`), asked again once an edit's settled, and
// what each way into it reaches, and what nothing ran (F-67).
export function activate(context: vscode.ExtensionContext, log?: Logger): void {
	const folder = vscode.workspace.workspaceFolders?.[0];

	if (folder === undefined) {
		return;
	}

	const root = folder.uri;
	const output = vscode.window.createOutputChannel("History");
	const readings = new Map<string, { "analysis": FileAnalysis; "revision": number }>();
	const manifests = new Map<string, WayIn[]>();
	const view = workspaceView(context, root);
	const reach = reachView(context, root, view);
	const edited = new Set<string>();
	let read = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let rescan = false;
	let queue = Promise.resolve();
	// (what nothing ran is of the program as it is: read again first, files made or deleted since included)
	const unrun = unrunView(context, root, view, async () => {
		rescan = true;
		queue = queue.then(async () => step()).catch(() => undefined);
		await queue;
	});

	const relative = (uri: vscode.Uri): string | undefined => (uri.scheme === root.scheme && uri.path.startsWith(root.path + "/")
		? uri.path.slice(root.path.length + 1)
		: undefined);

	async function readManifests(): Promise<void> {
		manifests.clear();

		for (const uri of await vscode.workspace.findFiles("**/package.json", "**/node_modules/**")) {
			const path = relative(uri);

			if (path !== undefined) {
				try {
					manifests.set(path, waysInManifest(new TextDecoder().decode(await vscode.workspace.fs.readFile(uri))));
				} catch {
					// (gone, or not JSON)
				}
			}
		}
	}

	async function step(attempt = 0): Promise<void> {
		const file = [...edited][0] ?? vscode.window.activeTextEditor?.document.uri.path;
		const asked = rescan;

		rescan = false;

		const ask = async (span?: Span): Promise<ReadAnswer | undefined> => {
			const response = await Promise.resolve(vscode.commands.executeCommand<{ "body"?: ReadAnswer } | undefined>("typescript.tsserverRequest", "_history.read", {
				"root": root.path,
				"known": Object.fromEntries([...readings].map(([path, reading]) => [path, reading.revision])),
				...file === undefined
					? {}
					: { "file": file },
				...asked
					? { "rescan": true }
					: {}
			})).catch(() => undefined);

			span?.end({
				"ready": response?.body?.ready === true,
				"count": Object.keys(response?.body?.files ?? {}).length,
				...response?.body?.error === undefined
					? {}
					: { "error": response.body.error }
			});

			return response?.body;
		};

		const answer = await (log === undefined
			? ask()
			: log.span("editor.extensions.history.read", {
					"count": attempt,
					...file === undefined
						? {}
						: { "path": file }
				}, ask));

		if (answer?.ready !== true) {
			// (asked again next time)
			rescan ||= asked;

			if (attempt < RETRIES) {
				setTimeout(() => {
					queue = queue.then(async () => step(attempt + 1));
				}, RETRY_MS);
			} else if (answer?.error !== undefined) {
				output.appendLine("The history plugin's engine didn't load: " + answer.error);
			} else {
				output.appendLine(`TypeScript's server didn't answer in ${String(RETRIES * RETRY_MS / 1000)} s: the program's read again on the next edit.`);
			}

			return;
		}

		for (const [path, reading] of Object.entries(answer.files ?? {})) {
			readings.set(path, reading);
		}

		const present = new Set(answer.paths ?? []);

		for (const path of [
			...readings.keys()
		]) {
			if (!present.has(path)) {
				readings.delete(path);
			}
		}

		edited.clear();

		const { graph, ways } = analysisOf(new Map([...readings].map(([path, reading]) => [path, reading.analysis])), manifests);
		const features = featuresOf([...ways].map(([each, its]) => ({ "file": each, "ways": its })));

		if (!read) {
			read = true;
			output.appendLine(`Read ${String(readings.size)} files: ${String(features.size)} ways in.`);
		}

		reach.read(features, graph);
		unrun.read(graph, new Map([...readings].map(([path, reading]) => [path, reading.analysis])));
	}

	const schedule = (delay: number): void => {
		if (timer !== undefined) {
			clearTimeout(timer);
		}

		timer = setTimeout(() => {
			timer = undefined;
			queue = queue.then(async () => step()).catch((error: unknown) => {
				output.appendLine("History failed to read the program: " + failureText(error));
			});
		}, delay);
	};

	context.subscriptions.push(
		output,
		vscode.commands.registerCommand("history.show", () => {
			output.show(true);
		}),
		vscode.workspace.onDidChangeTextDocument((event) => {
			const path = relative(event.document.uri);

			if (path !== undefined && LANGUAGES.has(event.document.languageId) && event.contentChanges.length > 0) {
				edited.add(path);
				schedule(IDLE_MS);
			}
		}),
		vscode.workspace.onDidSaveTextDocument((document) => {
			if (relative(document.uri) !== undefined && LANGUAGES.has(document.languageId)) {
				schedule(200);
			}
		})
	);

	const code = vscode.workspace.createFileSystemWatcher("**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}");
	const codeChanged = (uri: vscode.Uri): void => {
		const path = relative(uri);

		if (path !== undefined && isSource(path) && !path.includes("node_modules/") && !vscode.workspace.textDocuments.some((document) => document.uri.toString() === uri.toString() && document.isDirty)) {
			schedule(IDLE_MS);
		}
	};

	const filesChanged = (uri: vscode.Uri): void => {
		rescan = true;
		codeChanged(uri);
	};

	context.subscriptions.push(code, code.onDidCreate(filesChanged), code.onDidChange(codeChanged), code.onDidDelete(filesChanged));

	const watcher = vscode.workspace.createFileSystemWatcher("**/package.json");
	let manifestsDue = false;
	const manifestsChanged = (uri: vscode.Uri): void => {
		if (uri.path.includes("/node_modules/")) {
			return;
		}

		if (!manifestsDue) {
			manifestsDue = true;
			queue = queue.then(async () => {
				manifestsDue = false;
				await readManifests();
			}).catch(() => undefined);
		}

		schedule(IDLE_MS);
	};

	context.subscriptions.push(watcher, watcher.onDidChange(manifestsChanged), watcher.onDidCreate(manifestsChanged), watcher.onDidDelete(manifestsChanged));

	queue = queue.then(readManifests).catch(() => undefined);
	schedule(IDLE_MS);
}
