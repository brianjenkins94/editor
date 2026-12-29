import type { PostedValues, ValuesEvent } from "@brianjenkins94/editor-api";
import type * as vscodeApi from "vscode";
import { VALUES_CHANNEL } from "@brianjenkins94/editor-api/values";
import { isEntry } from "@brianjenkins94/util/env";

// What a session has posted so far, and what waits for more of it.
interface Coming { "came": number; "last": number; "waiting": { "after": number; "act": () => void }[] }

// What a session says in the order it said it (D-14): its values are posted here and its other events come through VS
// Code, so one that followed values says how many, and waits for them.
export function ordered(): { "came": (session: string) => void; "once": (session: string, after: number | undefined, act: () => void) => void; "ended": (session: string, act: () => void) => void } {
	const sessions = new Map<string, Coming>();

	function of(session: string): Coming {
		const coming = sessions.get(session) ?? { "came": 0, "last": 0, "waiting": [] };

		sessions.set(session, coming);

		return coming;
	}

	function once(session: string, after: number | undefined, act: () => void): void {
		const coming = of(session);

		coming.last = Math.max(coming.last, after ?? 0);

		if (coming.waiting.length === 0 && coming.came >= coming.last) {
			act();
		} else {
			coming.waiting.push({ "after": coming.last, "act": act });
		}
	}

	return {
		"came": function(session) {
			const coming = of(session);

			coming.came += 1;

			while (coming.waiting.length > 0 && coming.waiting[0].after <= coming.came) {
				coming.waiting.shift().act();
			}
		},
		"once": once,
		"ended": function(session, act) {
			once(session, undefined, function() {
				act();
				sessions.delete(session);
			});
		}
	};
}

// A channel of this Margin's own, whose name it tells any debugger that asks, to tell its sessions' values on.
export function listenForValues(vscode: typeof vscodeApi, heard: (session: string, live: boolean, event: ValuesEvent) => void): vscodeApi.Disposable {
	const channel = new BroadcastChannel(`editor.values.${crypto.randomUUID()}`);

	channel.onmessage = function({ data }: MessageEvent<PostedValues>) {
		heard(data.session, data.live, data.event);
	};

	return vscode.Disposable.from(vscode.commands.registerCommand(VALUES_CHANNEL, () => channel.name), new vscode.Disposable(function() {
		channel.close();
	}));
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const order = ordered();
	const heard: string[] = [];

	// A run's end comes through VS Code while its last values are still on their way, and is taken after them, so the run is
	// kept with every value it told; another run's isn't held up by it.
	order.came("run");
	order.once("run", 2, () => heard.push("ended"));
	order.ended("run", () => heard.push("kept"));
	order.once("other", undefined, () => heard.push("other"));
	assert.deepEqual(heard, ["other"]);

	order.came("run");
	assert.deepEqual(heard, ["other", "ended", "kept"]);
}
