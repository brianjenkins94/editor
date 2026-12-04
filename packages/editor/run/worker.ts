import type { Run } from "@brianjenkins94/tsval";
import { configure, InMemory, SingleBuffer } from "@zenfs/core";

export interface Started { "path": string; "cwd": string; "buffer": SharedArrayBuffer }

export type Said = { "log": string } | Ended;

// What the program ran, and the message of what it threw if it threw.
export interface Ended { "ran": Run["ran"]; "error"?: string }

function say(said: Said): void {
	postMessage(said);
}

// The program runs here, in a worker of its own, so one that doesn't end can be stopped. It reads the workspace the
// workbench mounts, the same buffer mounted here.
addEventListener("message", async function(event: MessageEvent) {
	const { path, cwd, buffer } = event.data as Started;

	await configure({
		"mounts": {
			"/": InMemory,
			"/workspace": { "backend": SingleBuffer, "buffer": buffer }
		}
	});

	// (TypeScript is 9 MB: it loads when a file is run, in the worker that runs it)
	const [{ run }, { Runtime }] = await Promise.all([import("@brianjenkins94/tsval"), import("almostnode/runtime")]);
	// A package or built-in the program imports runs in almostnode, not stepped, reading the workspace as the program does.
	const packages = new Runtime(undefined, { "cwd": cwd });
	const result = await run(path, {
		"globals": {
			"console": {
				"log": function(...values: unknown[]) {
					say({
						"log": values.map(String).join(" ")
					});
				}
			}
		},
		"load": (specifier, from) => packages.requireFrom(from)(specifier)
	});

	say("error" in result
		? {
				"ran": result.ran,
				"error": result.error instanceof Error
					? result.error.message
					: JSON.stringify(result.error)
			}
		: { "ran": result.ran });
}, { "once": true });
