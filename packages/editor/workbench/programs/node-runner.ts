import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type { Effect } from "@brianjenkins94/util/silo/evidence";
import type * as vscodeApi from "vscode";
import type { Bablr } from "../../bablr";
import type { RunTerminal } from "../../run";
import type { RunRegistry } from "./running";
import { requestOnce } from "@brianjenkins94/hub";
import { exitOf } from "../../run";
import { runInSession, sharedBuffer } from "../../run/session";
import { createDevServers } from "../dev-server";
import { createRunRegistry } from "./running";

export type NodeOutput = (stream: "out" | "err", data: string) => void;

// What types to a program: a line, or null for its end. A terminal keeps its own, so what's typed there goes to the
// program it started, not another's.
export type Typing = (type: ((typed: string | null) => void) | undefined) => void;

export interface NodeRunHooks {
	// (the id the terminal listed the run under)
	"run"?: string;
	"onOutput": NodeOutput;
	"signal"?: AbortSignal;
	"onListening"?: (port: number) => void;
	"typing"?: Typing;
	"terminal"?: RunTerminal;
	"noDebug"?: boolean;
	"runtimeArgs"?: string[];
	"env"?: Record<string, string>;
}

// What the terminal's commands call to run a program: in Run File's worker (D-13).
export interface NodeRunner {
	"runs": RunRegistry;
	"debug": (file: string, cwd: string, hooks: NodeRunHooks & { "args"?: string[] }) => Promise<number>;
	// (a window onto a port a run serves, for as long as it does)
	"openWindow": (port: number, path?: string) => void;
	"closeWindow": (port: number) => void;
	// (`config` is the vite.config.ts it takes, in place of the folder's own, and `page` the one its window opens on)
	"startDevServer": (port: number, root: string, options?: { "config"?: string; "page"?: string }) => Promise<string>;
	"stopDevServer": (port: number) => Promise<void>;
	"onDevServerUpdate": (port: number, handler: (message: unknown) => void) => () => void;
	"onDevServerClosed": (port: number, handler: () => void) => () => void;
	// (where a place in a page's module, 1-based as a stack says it, is in the workspace's file, from 0)
	"placeOf": (url: string, line: number, column: number) => { "path": string; "line": number; "column": number } | undefined;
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

export function createNodeRunner(vscode: typeof vscodeApi, hub: Hub, buffer: SharedArrayBuffer | undefined, bablr: Bablr, effects: (port: number) => Effect[], parent: Logger): NodeRunner {
	return {
		"runs": createRunRegistry(hub),
		// A program from the terminal is a run as Run File's is, a debug session (D-15), its log the terminal's output and
		// Ctrl-C its Cancel.
		"debug": async function(file, cwd, hooks) {
			const runtimeArgs = hooks.runtimeArgs ?? [];
			const imports = importsOf(runtimeArgs);

			if (runtimeArgs.length > imports.length * 2) {
				throw new Error("Not yet implemented.");
			}

			sharedBuffer(buffer);
			const { "promise": stopped, resolve } = Promise.withResolvers<void>();

			hooks.signal?.addEventListener("abort", () => {
				resolve();
			}, { "once": true });

			const result = await runInSession(vscode, file, {
				"title": "node",
				"run": hooks.run,
				"running": {
					"args": hooks.args,
					"cwd": cwd,
					"imports": imports,
					"env": hooks.env,
					"typing": function(type) {
						hooks.typing?.(type);
					},
					"terminal": hooks.terminal,
					"log": function(line) {
						hooks.onOutput("out", line + "\n");
					},
					"write": hooks.onOutput,
					"listening": hooks.onListening,
					"stopped": stopped
				}
			}, {
				"noDebug": hooks.noDebug,
				"quiet": true
			}).finally(function() {
				hooks.typing?.(undefined);
			});

			if (result !== undefined && "error" in result) {
				hooks.onOutput("err", result.error + "\n");
			}

			return exitOf(result);
		},
		"openWindow": function(port, path) {
			void requestOnce(hub, "preview.open", { "port": port, "path": path, "run": true }, { "timeoutMs": 30_000 }).catch(() => undefined);
		},
		"closeWindow": function(port) {
			hub.publish("preview.close", { "port": port });
		},
		...createDevServers(vscode, hub, bablr, effects, parent)
	};
}
