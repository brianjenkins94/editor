import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { Bablr } from "../bablr";
import { createRpcClient, portTransport } from "@brianjenkins94/hub";
import { virtualUrl } from "../shared/virtual-path";
import { startRun } from "../workbench/runs";
import { SPEC_BUILTINS } from "./builtins";
import { keepRun } from "./run";
import { serveSpecFiles } from "./serve";

export interface SpecResult { "titles": string[]; "outcome": "pass" | "fail" | "skip" | "todo"; "error"?: string; "ran"?: Record<string, number[]>; "versions"?: Record<string, string> }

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

export function installRunSpec(vscode: typeof vscodeApi, hub: Hub, bablr: Bablr, parent: Logger): void {
	vscode.commands.registerCommand("editor.spec.run", async () => {
		using span = parent.span("editor.spec.run");
		const uri = vscode.window.activeTextEditor?.document.uri;

		if (uri === undefined) {
			void vscode.window.showErrorMessage("Run Spec runs the spec open in the editor, and none is.");

			return;
		}

		const { path } = uri;
		let results: SpecResult[];

		try {
			results = await runAndKeep(vscode, uri, hub, bablr, span);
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

		const failed = results.filter((result) => result.outcome === "fail");

		void (failed.length === 0
			? vscode.window.showInformationMessage(`${String(results.length)} passed: ${path}`)
			: vscode.window.showErrorMessage(`${String(failed.length)} of ${String(results.length)} failed: ${failed.map((result) => `${result.titles.join(" › ")}: ${result.error ?? ""}`).join("; ")}`));
	});

	vscode.commands.registerCommand("editor.spec.runAll", async () => {
		using span = parent.span("editor.spec.runAll");
		const specs = (await vscode.workspace.findFiles("**/*.spec.mjs", "**/node_modules/**")).toSorted((one, other) => one.path.localeCompare(other.path));

		if (specs.length === 0) {
			void vscode.window.showErrorMessage("Run All Specs runs the workspace's specs (*.spec.mjs), and it has none.");

			return;
		}

		let tests = 0;
		const failed: string[] = [];

		await vscode.window.withProgress({ "location": vscode.ProgressLocation.Notification, "title": "Run All Specs" }, async function(progress) {
			for (const [index, uri] of specs.entries()) {
				const spec = vscode.workspace.asRelativePath(uri);

				progress.report({ "message": `${String(index + 1)} of ${String(specs.length)}: ${spec}` });

				try {
					const results = await runAndKeep(vscode, uri, hub, bablr, span);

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

async function runAndKeep(vscode: typeof vscodeApi, uri: vscodeApi.Uri, hub: Hub, bablr: Bablr, parent: Logger): Promise<SpecResult[]> {
	const root = vscode.workspace.getWorkspaceFolder(uri).uri.path;
	const entry = uri.path.slice(root.length + 1);
	const run = startRun(root, { "title": `Run Spec ${entry}`, "entry": entry, "runtime": "preview" }, bablr, parent);
	let results: SpecResult[];

	// (a spec that throws is kept too, as failing)
	try {
		results = await runSpec(uri.path, hub, parent);
	} catch (error) {
		await run.keep({ "exit": 1 });

		throw error;
	}

	await keepRun(run, entry, results);

	return results;
}

export async function runSpec(path: string, hub: Hub, parent: Logger): Promise<SpecResult[]> {
	using span = parent.span("editor.spec.start", { "path": path });
	const tab = await createRpcClient(hub).request("virtual.tab") as string;
	const base = location.pathname.slice(0, location.pathname.indexOf("/__vscode__/") + 1);
	const url = new URL(virtualUrl(base, tab, SPEC_PORT) + path.replace(/^\//u, ""), location.href).href;
	const unserve = serveSpecFiles(hub, tab, span);
	const worker = new Worker(new URL("./worker.ts", import.meta.url), { "type": "module" });
	const channel = new MessageChannel();
	const unlink = hub.link(portTransport(channel.port1));

	try {
		const { "promise": ended, resolve, reject } = Promise.withResolvers<SpecResult[]>();

		worker.addEventListener("message", (event: MessageEvent) => {
			const { results, error } = event.data as { "results"?: SpecResult[]; "error"?: string };

			if (results === undefined) {
				reject(new Error(error));
			} else {
				resolve(results);
			}
		});
		worker.addEventListener("error", (event) => {
			reject(new Error(event.message));
		});
		worker.postMessage({
			"url": url,
			"runner": runnerUrl(),
			"helpers": helpersUrl(),
			"builtins": SPEC_BUILTINS.map((name) => builtinUrl(name)),
			"hub": channel.port2
		}, [channel.port2]);

		const results = await ended;

		span.end({ "tests": results.length, "failed": results.filter((result) => result.outcome === "fail").length });

		return results;
	} finally {
		unserve();
		unlink();
		worker.terminate();
	}
}
