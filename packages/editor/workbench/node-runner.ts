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

// What Node's runtime arguments import before the program: `--import <specifier>` and `--import=<specifier>`.
function importsOf(runtimeArgs: string[]): string[] {
	return runtimeArgs.flatMap(function(arg, index) {
		if (arg.startsWith("--import=")) {
			return [
				arg.slice("--import=".length)
			];
		}

		return arg === "--import" && index + 1 < runtimeArgs.length
			? [runtimeArgs[index + 1]]
			: [];
	});
}

export function createNodeRunner(vscode: typeof vscodeApi, hub: Hub, buffer: SharedArrayBuffer | undefined, bablr: Bablr, parent: Logger): NodeRunner {
	// (what types to the program running in the terminal, while one is)
	let typing: ((typed: string | null) => void) | undefined;

	return {
		"runs": createRunRegistry(hub),
		// A program from the terminal is a run as Run File's is, its log the terminal's output and Ctrl-C its Cancel.
		"debug": async function(file, cwd, env, hooks) {
			const runtimeArgs = hooks.runtimeArgs ?? [];
			const imports = importsOf(runtimeArgs);

			if (runtimeArgs.length > imports.length * 2) {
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
				"cwd": cwd,
				"imports": imports,
				"typing": function(type) {
					typing = type;
				},
				"log": function(line) {
					hooks.onOutput("out", line + "\n");
				},
				"write": hooks.onOutput,
				"stopped": stopped
			}, bablr, parent).finally(function() {
				typing = undefined;
			});

			if (result !== undefined && "error" in result) {
				hooks.onOutput("err", result.error + "\n");
			}

			return {
				"attached": true,
				"exitCode": exitOf(result)
			};
		},
		"sendStdin": function(data) {
			typing?.(data);
		},
		"endStdin": function() {
			typing?.(null);
		},
		"isRunning": function() {
			return typing !== undefined;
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
