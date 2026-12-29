import type { AfterValues, PostedValues, ValuesEvent } from ".";
import type { Commands } from "./annotations";
import { isEntry } from "@brianjenkins94/util/env";

// The command the Margin answers with the name of the channel it hears values on.
export const VALUES_CHANNEL = "margin.valuesChannel";

// How any debugger tells the Margin a session's values as they're made: on the Margin's channel, which copies each once,
// where VS Code writes a custom event as JSON three times (D-14). Where there's no Margin to ask, each is that event, which
// `event` sends. The two ways don't keep each other's order, so the session's `ended` and `ask` say what `after` answers.
export async function valuesOf(commands: Commands, { id, configuration }: { "id": string; "configuration": Record<string, unknown> }, event: (values: ValuesEvent) => void): Promise<{ "tell": (values: ValuesEvent) => void; "after": () => AfterValues; "close": () => void }> {
	const name = await Promise.resolve(commands.executeCommand<string>(VALUES_CHANNEL)).catch(() => undefined);

	if (name === undefined) {
		return { "tell": event, "after": () => ({}), "close": () => undefined };
	}

	const channel = new BroadcastChannel(name);
	let told = 0;

	return {
		"tell": function(values) {
			channel.postMessage({ "session": id, "live": configuration["__live"] === true, "event": values } satisfies PostedValues);
			told += 1;
		},
		"after": () => ({ "after": told }),
		"close": () => { channel.close(); }
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { until } = await import("@brianjenkins94/util/until");
	const session = { "id": "run", "configuration": {} };
	const values = (line: number): ValuesEvent => ({ "file": "/workspace/dozer.ts", "values": [{ "line": line, "name": "speed", "value": "12", "kind": "bind", "call": 0, "turns": [] }], "calls": [], "dropped": 0 });
	const heard: PostedValues[] = [];
	const margin = new BroadcastChannel("editor.values.test");

	margin.onmessage = function({ data }: { "data": unknown }) {
		heard.push(data as PostedValues);
	};

	// A debugger's values reach a Margin that's asked where it hears them, and what's told after them says how many to wait for.
	const posted = await valuesOf({ "executeCommand": <T>(command: string) => Promise.resolve((command === VALUES_CHANNEL
		? margin.name
		: undefined) as T) }, session, () => assert.fail("told as an event"));

	posted.tell(values(0));
	posted.tell(values(1));
	assert.deepEqual(posted.after(), { "after": 2 });
	await until("both", () => heard.length === 2 || undefined);
	assert.deepEqual(heard.map(({ session, live, event }) => [session, live, event.values[0].line]), [["run", false, 0], ["run", false, 1]]);
	posted.close();
	margin.close();

	// With no Margin, they're the session's events, which keep their order themselves.
	const events: ValuesEvent[] = [];
	const alone = await valuesOf({ "executeCommand": () => Promise.reject(new Error("command not found")) }, session, (event) => events.push(event));

	alone.tell(values(0));
	assert.equal(events.length, 1);
	assert.deepEqual(alone.after(), {});
}
