import type { Without } from "@brianjenkins94/tsval";
import type * as vscodeApi from "vscode";
import type { Ended } from "./worker";
import { createHub } from "@brianjenkins94/hub";
import { testId } from "@brianjenkins94/util/silo/evidence";
import { exitOf } from ".";
import { policyOf } from "../capabilities/policy";
import { syncVersions } from "../workbench/versions";
import { runHost } from "./host";
import { CONTROL_BYTES, told } from "./paused";
import { sharedBuffer } from "./session";

// How long a run may go on: by the clock, and by how many statements it starts.
export interface Longest { "ms": number; "statements"?: number }

// (a run without a statement can go on forever, as a loop without what ends it does: past this many times what the whole
// run did, and never less than this, it's stopped, and that's noticed. A loop is stopped by what it starts, and
// what only waits by the clock)
const MORE = 4;
const LEAST_MS = 10_000;
const LEAST_STATEMENTS = 20_000;

export function longestOf(ms: number, whole: Ended | undefined): Longest {
	const started = Object.values(whole?.covered ?? {}).flatMap(({ statements }) => statements).reduce((sum, { count }) => sum + count, 0);

	return { "ms": Math.max(LEAST_MS, ms * MORE), "statements": Math.max(LEAST_STATEMENTS, started * MORE) };
}

// How each test came out: a test file's, or a module's inline tests as the one they are.
export function outcomesOf(file: string, ended: Ended | undefined): Map<string, boolean> {
	return new Map(ended?.tests === undefined
		? [
				[
					testId(file, []),
					exitOf(ended) === 0
				]
			]
		: ended.tests.map((test) => [
				testId(file, test.titles),
				test.outcome !== "fail"
			]));
}

// One run that's only tried: it isn't kept, shows nothing, and is linked to a hub of its own, so what it does without
// a statement reaches nothing of the editor's. What it came to, or undefined if it was stopped or took too long.
export function trialRunner(vscode: typeof vscodeApi, buffer: SharedArrayBuffer | undefined) {
	return async function tried(uri: vscodeApi.Uri, root: string, without: Without[] | undefined, longest: Longest, stopped: Promise<void>, hear: (text: string) => void): Promise<Ended | undefined> {
		const host = await runHost(sharedBuffer(buffer), () => undefined);
		const { "promise": ended, resolve, reject } = Promise.withResolvers<Ended | undefined>();
		const alone = createHub({ "id": "trial" });
		const timer = setTimeout(function() {
			resolve(undefined);
		}, longest.ms);
		let hubHeard: ((message: unknown) => void) | undefined;

		void stopped.then(function() {
			resolve(undefined);
		});

		const hosted = host.start({
			"path": uri.path,
			"cwd": root,
			"breakpoints": { "files": {} },
			"control": told(new Int32Array(CONTROL_BYTES / Int32Array.BYTES_PER_ELEMENT)),
			"policy": policyOf(root),
			"trial": { "without": without, "most": longest.statements }
		}, function(message) {
			if ("failed" in message) {
				reject(new Error(message.failed));
			} else if ("hub" in message.said) {
				hubHeard?.(message.said.hub);
			} else if ("log" in message.said) {
				hear(message.said.log + "\n");
			} else if ("write" in message.said) {
				hear(message.said.write);
			} else if ("ran" in message.said) {
				resolve(message.said);
			}
		});
		const unlink = alone.link({
			"send": function(message) {
				hosted.say({ "hub": message });
			},
			"listen": function(hears) {
				hubHeard = hears;

				return function() {
					hubHeard = undefined;
				};
			}
		});

		void syncVersions(vscode).finally(function() {
			hosted.say({ "synced": true });
		});

		try {
			return await ended;
		} finally {
			clearTimeout(timer);
			hosted.stop();
			unlink();
		}
	};
}
