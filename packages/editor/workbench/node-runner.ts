import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { Bablr } from "../bablr";
import type { RunRegistry } from "./running";
import { exitOf, runInWorker } from "../run";
import { createRunRegistry } from "./running";

export type NodeOutput = (stream: "out" | "err", data: string) => void;

export interface NodeRunHooks {
	"runId"?: string;
	"onOutput": NodeOutput;
	"signal"?: AbortSignal;
	"onListening"?: (port: number) => void;
	"noDebug"?: boolean;
	"runtimeArgs"?: string[];
}

// What the terminal's commands call to run a program: in Run File's worker (D-13).
export interface NodeRunner {
	"runs": RunRegistry;
	"debug": (file: string, cwd: string, env: Record<string, string>, hooks: NodeRunHooks & { "args"?: string[] }) => Promise<{ "attached": boolean; "exitCode": number }>;
	"sendStdin": (data: string) => void;
	"endStdin": () => void;
	"isRunning": () => boolean;
	"startDevServer": (port: number, root: string) => Promise<string>;
	"stopDevServer": (port: number) => Promise<void>;
	"onDevServerUpdate": (port: number, handler: (message: unknown) => void) => () => void;
	"onDevServerClosed": (port: number, handler: () => void) => () => void;
}

export function createNodeRunner(vscode: typeof vscodeApi, hub: Hub, buffer: SharedArrayBuffer | undefined, bablr: Bablr, parent: Logger): NodeRunner {
	return {
		"runs": createRunRegistry(hub),
		// A program from the terminal is a run as Run File's is, its log the terminal's output and Ctrl-C its Cancel.
		"debug": async function(file, cwd, env, hooks) {
			if ((hooks.runtimeArgs ?? []).length > 0) {
				throw new Error("Not yet implemented.");
			}

			if (buffer === undefined) {
				throw new Error("A program runs in a worker, which reads the workspace the editor shares with it, and this page can't share it: it isn't cross-origin isolated.");
			}

			const { "promise": stopped, resolve } = Promise.withResolvers<void>();

			hooks.signal?.addEventListener("abort", () => {
				resolve();
			}, { "once": true });

			const result = await runInWorker(vscode, vscode.Uri.file(file), buffer, "node", {
				"args": hooks.args,
				"log": function(line) {
					hooks.onOutput("out", line + "\n");
				},
				"write": hooks.onOutput,
				"stopped": stopped
			}, bablr, parent);

			if (result !== undefined && "error" in result) {
				hooks.onOutput("err", result.error + "\n");
			}

			return {
				"attached": true,
				"exitCode": exitOf(result)
			};
		},
		"sendStdin": function(data) {
			throw new Error("Not yet implemented.");
		},
		"endStdin": function() {
			throw new Error("Not yet implemented.");
		},
		"isRunning": function() {
			throw new Error("Not yet implemented.");
		},
		"startDevServer": function(port, root) {
			throw new Error("Not yet implemented.");
		},
		"stopDevServer": function(port) {
			throw new Error("Not yet implemented.");
		},
		"onDevServerUpdate": function(port, handler) {
			throw new Error("Not yet implemented.");
		},
		"onDevServerClosed": function(port, handler) {
			throw new Error("Not yet implemented.");
		}
	};
}
