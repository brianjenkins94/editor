import type * as vscodeApi from "vscode";
import type { Running } from ".";
import type { Ended } from "./worker";

// What a run started from somewhere else hands its session (D-15): its title, as its run is kept, and what it hands the
// run, where its output goes, its stdin, what stops it, its arguments, directory and imports. An agent's run isn't the
// person's to step: their breakpoints don't stop it, and it shows no debug toolbar.
// `live` asks nothing (D-17). `enter` is the line (from 0) of a program the editor wrote, whose call the person steps into:
// the session stops where that call's own code starts, and never shows the program that made it.
// Its `run`, when the starter lists it (the run registry's), is the id the run is kept under.
export interface Launched { "title": string; "run"?: string; "running": Pick<Running, "args" | "cwd" | "imports" | "execArgv" | "env" | "terminal" | "typing" | "channel" | "log" | "write" | "listening" | "stopped">; "agent"?: true; "live"?: true; "enter"?: number }

const launches = new Map<string, Launched & { "ended": PromiseWithResolvers<Ended | undefined> }>();

// The session's side: what its launch was handed, once, and where to say how the run ended.
export function launchOf(id: unknown): (Launched & { "ended": PromiseWithResolvers<Ended | undefined> }) | undefined {
	if (typeof id !== "string") {
		return undefined;
	}

	const launched = launches.get(id);

	launches.delete(id);

	return launched;
}

// The workspace's buffer, which a run's worker reads the workspace through: a page that isn't cross-origin isolated
// can't share one, and runs nothing.
export function sharedBuffer(buffer: SharedArrayBuffer | undefined): SharedArrayBuffer {
	if (buffer === undefined) {
		throw new Error("A program runs in a worker, which reads the workspace the editor shares with it, and this page can't share it: it isn't cross-origin isolated.");
	}

	return buffer;
}

// A run as a debug session of the editor's debugger, as Run File and the terminal start one (D-15): it comes to what the
// run came to, undefined if it was stopped. Its output stays where the starter sends it, so the session doesn't open the
// Debug Console, and the terminal's doesn't open the Run and Debug view either.
export async function runInSession(vscode: typeof vscodeApi, file: string, launched: Launched, options: { "noDebug"?: boolean; "quiet"?: boolean } = {}): Promise<Ended | undefined> {
	const id = crypto.randomUUID();
	const ended = Promise.withResolvers<Ended | undefined>();

	launches.set(id, { ...launched, "ended": ended });

	const started = await vscode.debug.startDebugging(undefined, {
		"type": "tsval",
		"request": "launch",
		"name": `${launched.title} ${vscode.workspace.asRelativePath(file, false)}`,
		"program": file,
		"internalConsoleOptions": "neverOpen",
		"__launch": id,
		// (and the run it's kept under, so what it asks is matched to where it was started: the terminal's line, say)
		"__run": launched.run
	}, {
		"noDebug": options["noDebug"] === true,
		"suppressDebugView": options["quiet"] === true || launched.agent === true,
		"suppressDebugToolbar": launched.agent === true
	});

	if (!started) {
		launches.delete(id);

		throw new Error("The run's debug session didn't start.");
	}

	return ended.promise;
}

// A run's exit, as a shell has it: 130 for a program stopped, 1 for one that threw, and a program's own for one that
// called process.exit.
export function exitOf(result: Ended | undefined): number {
	if (result === undefined) {
		return 130;
	}

	if (result.exit !== undefined) {
		return result.exit;
	}

	return "error" in result
		? 1
		: 0;
}
