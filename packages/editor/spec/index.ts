import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { Bablr } from "../bablr";
import type { OwnExtension } from "../workbench/extensions";
import type { Took } from "../shared/coverage";
import type { RunRegistry } from "../workbench/running";
import { watchWorker } from "@brianjenkins94/editor-api/failures";
import { portTransport, requestOnce } from "@brianjenkins94/hub";
import { virtualUrl } from "../shared/virtual-path";
import { startRun } from "../workbench/runs";
import { SPEC_BUILTINS } from "./builtins";
import { keepRun } from "./run";
import { serveSpecFiles } from "./serve";

export interface SpecResult { "titles": string[]; "outcome": "pass" | "fail" | "skip" | "todo"; "error"?: string; "ran"?: Record<string, number[]>; "versions"?: Record<string, string> }

// (and where the time of what it drove went)
interface Ran { "results": SpecResult[]; "took": Took[] }

export const SPEC_PORT = 0;

export function runnerUrl(): string {
	return new URL("spec/runner.js", location.href).href;
}

export function helpersUrl(): string {
	return new URL("spec/editor.js", location.href).href;
}

export function builtinUrl(name: string): string {
	return new URL(`spec/node/${name}.js`, location.href).href;
}

export const specExtension: OwnExtension = {
	"name": "spec",
	"contributes": {
		"commands": [
			{
				"command": "editor.spec.run",
				"title": "Run Spec",
				"category": "Test"
			},
			{
				"command": "editor.spec.runAll",
				"title": "Run All Specs",
				"category": "Test"
			}
		]
	}
};

export function installRunSpec(vscode: typeof vscodeApi, hub: Hub, bablr: Bablr, runs: RunRegistry, parent: Logger): void {
	vscode.commands.registerCommand("editor.spec.run", async () => {
		using span = parent.span("editor.spec.run");
		const uri = vscode.window.activeTextEditor?.document.uri;

		if (uri === undefined) {
			void vscode.window.showErrorMessage("Run Spec runs the spec open in the editor, and none is.");

			return;
		}

		const { path } = uri;
		// (the spec is served from the disk, so what's run is what's saved)
		const open = vscode.workspace.textDocuments.find((document) => document.uri.toString() === uri.toString());

		if (open?.isDirty === true) {
			await open.save();
		}

		let results: SpecResult[] | undefined;

		try {
			results = await vscode.window.withProgress({ "location": vscode.ProgressLocation.Notification, "title": `Run Spec ${vscode.workspace.asRelativePath(uri)}`, "cancellable": true }, async (_progress, cancelled) => runAndKeep(vscode, uri, hub, bablr, runs, stoppedBy(cancelled), span));
		} catch (error) {
			span.error("the run failed", {
				"error": error instanceof Error
					? error.message
					: String(error)
			});
			void vscode.window.showErrorMessage(`Run Spec couldn't run ${path}: ${error instanceof Error
				? error.message
				: String(error)}`);

			return;
		}

		if (results === undefined) {
			void vscode.window.showInformationMessage(`Run Spec stopped: ${path}`);

			return;
		}

		const failed = results.filter((result) => result.outcome === "fail");

		void (failed.length === 0
			? vscode.window.showInformationMessage(`${String(results.length)} passed: ${path}`)
			: vscode.window.showErrorMessage(`${String(failed.length)} of ${String(results.length)} failed: ${failed.map((result) => `${result.titles.join(" › ")}: ${result.error ?? ""}`).join("; ")}`));
	});

	vscode.commands.registerCommand("editor.spec.runAll", async () => {
		using span = parent.span("editor.spec.runAll");
		const specs = (await vscode.workspace.findFiles("**/*.spec.ts", "**/node_modules/**")).toSorted((one, other) => one.path.localeCompare(other.path));

		if (specs.length === 0) {
			void vscode.window.showErrorMessage("Run All Specs runs the workspace's specs (*.spec.ts), and it has none.");

			return;
		}

		let tests = 0;
		const failed: string[] = [];

		await vscode.window.withProgress({ "location": vscode.ProgressLocation.Notification, "title": "Run All Specs", "cancellable": true }, async function(progress, cancelled) {
			const stopped = stoppedBy(cancelled);

			for (const [index, uri] of specs.entries()) {
				if (cancelled.isCancellationRequested) {
					break;
				}

				const spec = vscode.workspace.asRelativePath(uri);

				progress.report({ "message": `${String(index + 1)} of ${String(specs.length)}: ${spec}` });

				try {
					const results = await runAndKeep(vscode, uri, hub, bablr, runs, stopped, span) ?? [];

					tests += results.length;
					failed.push(...results.filter((result) => result.outcome === "fail").map((result) => `${spec} › ${result.titles.join(" › ")}: ${result.error ?? ""}`));
				} catch (error) {
					failed.push(`${spec}: ${error instanceof Error
						? error.message
						: String(error)}`);
				}
			}
		});
		span.end({ "specs": specs.length, "tests": tests, "failed": failed.length });

		void (failed.length === 0
			? vscode.window.showInformationMessage(`${String(tests)} passed in ${String(specs.length)} specs.`)
			: vscode.window.showErrorMessage(`${String(failed.length)} failed in ${String(specs.length)} specs: ${failed.join("; ")}`));
	});
}

// (a promise that settles when the person cancels)
function stoppedBy(cancelled: vscodeApi.CancellationToken): Promise<void> {
	const { promise, resolve } = Promise.withResolvers<void>();

	cancelled.onCancellationRequested(() => {
		resolve();
	});

	return promise;
}

// The spec's results, kept as a run, and listed while it runs under the same id: undefined, and kept as stopped, when it's
// stopped.
async function runAndKeep(vscode: typeof vscodeApi, uri: vscodeApi.Uri, hub: Hub, bablr: Bablr, runs: RunRegistry, stopped: Promise<void>, parent: Logger): Promise<SpecResult[] | undefined> {
	const root = vscode.workspace.getWorkspaceFolder(uri).uri.path;
	const entry = uri.path.slice(root.length + 1);
	const title = `Run Spec ${entry}`;
	const run = startRun(root, { "title": title, "entry": entry, "runtime": "preview" }, bablr, parent);
	const { "promise": halted, "resolve": halt } = Promise.withResolvers<void>();
	const listed = runs.start({
		"title": title,
		"kind": "task",
		"cwd": root,
		"origin": { "other": "Run Spec" },
		"entry": uri.path,
		"runtime": "preview"
	}, halt, undefined, run.id);
	let ran: Ran | undefined;

	// (a spec that throws is kept too, as failing)
	try {
		ran = await runSpec(uri.path, hub, parent, Promise.race([stopped, halted]));
	} catch (error) {
		listed.end(1);
		await run.keep({ "exit": 1 });

		throw error;
	}

	if (ran === undefined) {
		listed.end(130, true);
		await run.keep({ "exit": 130, "stopped": true });

		return undefined;
	}

	const { results, took } = ran;

	// (why, before it's kept: a runner that sees only what's kept and printed says so then)
	for (const { titles, error, outcome } of results) {
		if (outcome === "fail") {
			parent.warn("a test failed", { "error": error ?? "", "test": titles.join(" › ") });
		}
	}

	listed.end(results.every((result) => result.outcome !== "fail")
		? 0
		: 1);
	await keepRun(run, entry, results, took);

	return results;
}

// What a spec's tests came to, or undefined when it's stopped first: its worker ends either way.
async function runSpec(path: string, hub: Hub, parent: Logger, stopped?: Promise<void>): Promise<Ran | undefined> {
	using span = parent.span("editor.spec.start", { "path": path });
	const tab = await requestOnce(hub, "virtual.tab") as string;
	const base = location.pathname.slice(0, location.pathname.indexOf("/__vscode__/") + 1);
	const url = new URL(virtualUrl(base, tab, SPEC_PORT) + path.replace(/^\//u, ""), location.href).href;
	const unserve = serveSpecFiles(hub, tab, span);
	const worker = new Worker(new URL("./worker.ts", import.meta.url), { "type": "module" });
	const channel = new MessageChannel();
	const unlink = hub.link(portTransport(channel.port1));

	try {
		const { "promise": ended, resolve, reject } = Promise.withResolvers<Ran>();

		worker.addEventListener("message", (event: MessageEvent) => {
			const { results, took, error } = event.data as Partial<Ran> & { "error"?: string };

			if (results === undefined) {
				reject(new Error(error));
			} else {
				resolve({ "results": results, "took": took ?? [] });
			}
		});
		// (a module that couldn't load says so, where its error event's message is empty)
		watchWorker(worker, "spec-worker", function(message) {
			reject(new Error(message));
		});
		worker.postMessage({
			"url": url,
			"runner": runnerUrl(),
			"helpers": helpersUrl(),
			"builtins": SPEC_BUILTINS.map((name) => builtinUrl(name)),
			"hub": channel.port2
		}, [channel.port2]);

		const ran = await (stopped === undefined
			? ended
			: Promise.race([
					ended,
					stopped.then(() => undefined)
				]));

		if (ran === undefined) {
			span.end({ "stopped": true });

			return undefined;
		}

		span.end({ "tests": ran.results.length, "failed": ran.results.filter((result) => result.outcome === "fail").length });

		return ran;
	} finally {
		unserve();
		unlink();
		worker.terminate();
	}
}
