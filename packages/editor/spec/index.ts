import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import { createRpcClient, portTransport } from "@brianjenkins94/hub";
import { virtualUrl } from "../shared/virtual-path";
import { keepRun } from "./run";
import { serveSpecFiles } from "./serve";

export interface SpecResult { "titles": string[]; "outcome": "pass" | "fail" | "skip" | "todo"; "error"?: string; "ran"?: Record<string, number[]> }

export const SPEC_PORT = 0;

export function runnerUrl(): string {
	return new URL("spec/runner.js", location.href).href;
}

export function helpersUrl(): string {
	return new URL("spec/editor.js", location.href).href;
}

export function installRunSpec(vscode: typeof vscodeApi, hub: Hub, parent: Logger): void {
	vscode.commands.registerCommand("editor.spec.run", async () => {
		using span = parent.span("editor.spec.run");
		const uri = vscode.window.activeTextEditor?.document.uri;

		if (uri === undefined) {
			void vscode.window.showErrorMessage("Run Spec runs the spec open in the editor, and none is.");

			return;
		}

		const path = uri.path;
		const startedAt = new Date().toISOString();
		let results: SpecResult[];

		try {
			results = await runSpec(path, hub, span);
			await keepRun(vscode.workspace.getWorkspaceFolder(uri)!.uri.path, path, startedAt, results, span);
		} catch (error) {
			span.error("the run failed", { "error": error instanceof Error ? error.message : String(error) });
			void vscode.window.showErrorMessage(`Run Spec couldn't run ${path}: ${error instanceof Error ? error.message : String(error)}`);

			return;
		}

		const failed = results.filter((result) => result.outcome === "fail");

		void (failed.length === 0
			? vscode.window.showInformationMessage(`${String(results.length)} passed: ${path}`)
			: vscode.window.showErrorMessage(`${String(failed.length)} of ${String(results.length)} failed: ${failed.map((result) => `${result.titles.join(" › ")}: ${result.error ?? ""}`).join("; ")}`));
	});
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
		worker.postMessage({ "url": url, "runner": runnerUrl(), "helpers": helpersUrl(), "hub": channel.port2 }, [channel.port2]);

		const results = await ended;

		span.end({ "tests": results.length, "failed": results.filter((result) => result.outcome === "fail").length });

		return results;
	} finally {
		unserve();
		unlink();
		worker.terminate();
	}
}
