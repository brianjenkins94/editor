import type { Effect } from "@brianjenkins94/util/silo/evidence";
import type { Asked } from "../capabilities/gate";
import type { WorkspaceChange } from "../shared/workspace-changes";
import { isEntry } from "@brianjenkins94/util/env";

// What a thread says past the program that started it, which may wait on it, hearing nothing: what it wrote, as it's
// written, as a thread may never be idle to tell it later; what its calls did, of each kind as many as it's made; a call
// the policy asks about, which it waits on (D-73); and the hub's.
export type ThreadSays = { "wrote": WorkspaceChange[] } | { "effects": Effect[] } | { "asks": Asked; "reply": SharedArrayBuffer } | { "hub": unknown };

export interface ThreadHeard { "hub": unknown }

// What's answered where a worker waits for it: its length, then its JSON, and the first word set once it's there
// (run/host/serve.ts writes it).
export function reply(most: number, ask: (buffer: SharedArrayBuffer) => void): unknown {
	const buffer = new SharedArrayBuffer(8, { "maxByteLength": most });
	const words = new Int32Array(buffer, 0, 2);

	ask(buffer);
	Atomics.wait(words, 0, 0);

	return JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, words[1]).slice()));
}

// What a thread's calls did, told as it's counted: a kind of call as it's first made, since a thread may never be idle to tell it
// later, and how many times once it is, or before something may end it.
export class Effects extends Map<string, Effect> {
	private readonly changed = new Map<string, Effect>();
	private readonly say: (effects: Effect[]) => void;
	private telling: ReturnType<typeof setTimeout> | undefined;

	public constructor(say: (effects: Effect[]) => void) {
		super();
		this.say = say;
	}

	public override set(kind: string, effect: Effect): this {
		const known = this.has(kind);

		super.set(kind, effect);
		this.changed.set(kind, effect);

		if (known) {
			this.telling ??= setTimeout(() => {
				this.tell();
			});
		} else {
			this.tell();
		}

		return this;
	}

	public tell(): void {
		clearTimeout(this.telling);
		this.telling = undefined;

		if (this.changed.size > 0) {
			this.say([...this.changed.values()]);
			this.changed.clear();
		}
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const told: string[] = [];
	const effects = new Effects(function(changed) {
		told.push(changed.map(({ resource, calls }) => `${resource} ${calls}`).join(", "));
	});
	const made = (resource: string, calls: number): Effect => ({ "capability": "fs:write", "resource": resource, "how": "made", "calls": calls, "decided": "policy" });

	// A thread's first write of a file is told as it's made, since it may block or be ended next; how many more there were is
	// told once, when it's idle, or before it says what may have it ended.
	effects.set("a", made("a", 1));
	assert.deepEqual(told, ["a 1"]);
	effects.set("a", made("a", 2));
	effects.set("a", made("a", 3));
	assert.deepEqual(told, ["a 1"]);
	await new Promise(function(resolve) {
		setTimeout(resolve, 5);
	});
	assert.deepEqual(told, ["a 1", "a 3"]);
	effects.set("a", made("a", 4));
	effects.tell();
	effects.tell();
	assert.deepEqual(told, ["a 1", "a 3", "a 4"]);

	// What a worker waits on is read as the host answers it.
	assert.deepEqual(reply(1024, function(buffer) {
		const bytes = new TextEncoder().encode("{\"verdict\":\"allow\"}");

		buffer.grow(8 + bytes.length);
		new Uint8Array(buffer, 8).set(bytes);
		new Int32Array(buffer, 0, 2).set([1, bytes.length]);
	}), { "verdict": "allow" });
}
