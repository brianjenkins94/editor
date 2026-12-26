import { isEntry } from "@brianjenkins94/util/env";

const LONG_MS = 1000;

// How often a hidden tab draws, which a browser gives no frames: what waits for one, as VS Code's status bar does, still comes.
const HIDDEN_FRAME_MS = 100;

const FIRST_ID = 1_000_000_000;

const CLOCK = "const timers = new Map(); onmessage = ({ data }) => { const { id, ms, repeat } = data; clearTimeout(timers.get(id)); clearInterval(timers.get(id)); timers.delete(id); if (ms !== undefined) { timers.set(id, repeat ? setInterval(() => { postMessage(id); }, ms) : setTimeout(() => { timers.delete(id); postMessage(id); }, ms)); } };";

type Callback = (...args: unknown[]) => void;

interface Realm {
	"setTimeout": typeof globalThis.setTimeout;
	"setInterval": typeof globalThis.setInterval;
	"clearTimeout": typeof globalThis.clearTimeout;
	"clearInterval": typeof globalThis.clearInterval;
	"requestAnimationFrame"?: typeof globalThis.requestAnimationFrame;
	"cancelAnimationFrame"?: typeof globalThis.cancelAnimationFrame;
	"Worker"?: typeof Worker;
	"document"?: { "hidden": boolean };
	"__hiddenTabTimers"?: true;
}

function installHiddenTabTimers(realm: Realm = globalThis): void {
	if (realm.__hiddenTabTimers === true || realm.Worker === undefined) {
		return;
	}

	let clock: Worker;

	try {
		clock = new realm.Worker(URL.createObjectURL(new Blob([CLOCK], { "type": "text/javascript" })));
	} catch {
		return;
	}

	realm.__hiddenTabTimers = true;

	const own = {
		"setTimeout": realm.setTimeout.bind(realm),
		"setInterval": realm.setInterval.bind(realm),
		"clearTimeout": realm.clearTimeout.bind(realm),
		"clearInterval": realm.clearInterval.bind(realm)
	};
	const pending = new Map<number, { "callback": Callback; "args": unknown[]; "repeat": boolean }>();
	let next = FIRST_ID;

	clock.addEventListener("message", ({ data }: MessageEvent<number>) => {
		const timer = pending.get(data);

		if (timer === undefined) {
			return;
		}

		if (!timer.repeat) {
			pending.delete(data);
		}

		timer.callback.apply(realm, timer.args);
	});

	const set = (repeat: boolean) => (handler: unknown, ms?: number, ...args: unknown[]): number => {
		const delay = Number(ms) || 0;

		if (typeof handler !== "function" || (realm.document?.hidden !== true && delay < LONG_MS)) {
			return (repeat ? own.setInterval : own.setTimeout)(handler as Callback, ms, ...args) as unknown as number;
		}

		const id = next;

		next += 1;
		pending.set(id, { "callback": handler as Callback, "args": args, "repeat": repeat });
		clock.postMessage({ "id": id, "ms": delay, "repeat": repeat });

		return id;
	};

	const clear = (theirs: (id?: number) => void) => (id?: number): void => {
		if (typeof id === "number" && id >= FIRST_ID) {
			if (pending.delete(id)) {
				clock.postMessage({ "id": id });
			}
		} else {
			theirs(id);
		}
	};

	realm.setTimeout = set(false) as unknown as typeof globalThis.setTimeout;
	realm.setInterval = set(true) as unknown as typeof globalThis.setInterval;
	realm.clearTimeout = clear(own.clearTimeout) as typeof globalThis.clearTimeout;
	realm.clearInterval = clear(own.clearInterval) as typeof globalThis.clearInterval;

	if (realm.requestAnimationFrame !== undefined) {
		const ownFrame = realm.requestAnimationFrame.bind(realm);

		realm.requestAnimationFrame = (callback) => (realm.document?.hidden === true
			? set(false)(() => { callback(performance.now()); }, HIDDEN_FRAME_MS)
			: ownFrame(callback));
		realm.cancelAnimationFrame = clear(realm.cancelAnimationFrame.bind(realm));
	}
}

installHiddenTabTimers();

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { resolveObjectURL } = await import("node:buffer");

	type Listener = (event: { "data": unknown }) => void;

	// A worker running the clock's own script, read from the URL it's given, with Node's timers.
	class ClockWorker {
		private readonly listeners: Listener[] = [];
		private readonly started: Promise<Listener>;

		public constructor(url: string) {
			const post = (data: unknown) => {
				setTimeout(() => {
					for (const listener of this.listeners) {
						listener({ "data": data });
					}
				});
			};

			// eslint-disable-next-line no-new-func, ts/no-implied-eval -- running the clock's script as its worker would is this stand-in's point
			this.started = resolveObjectURL(url).text().then((source) => new Function("postMessage", "setTimeout", "setInterval", "clearTimeout", "clearInterval", `let onmessage; ${source} return onmessage;`)(post, setTimeout, setInterval, clearTimeout, clearInterval) as Listener);
		}

		public addEventListener(_type: string, listener: Listener): void {
			this.listeners.push(listener);
		}

		public postMessage(data: unknown): void {
			void this.started.then(function(onmessage) {
				onmessage({ "data": data });
			});
		}
	}

	// A realm whose own timers are counted, in a tab that's hidden or not.
	function realm(hidden: boolean) {
		const own: [string, number][] = [];
		const scope = {
			"document": { "hidden": hidden },
			"setTimeout": function(callback: Callback, ms: number, ...args: unknown[]) {
				own.push(["timeout", ms]);

				return setTimeout(callback, ms, ...args);
			},
			"setInterval": function(callback: Callback, ms: number, ...args: unknown[]) {
				own.push(["interval", ms]);

				return setInterval(callback, ms, ...args);
			},
			"clearTimeout": clearTimeout,
			"clearInterval": clearInterval,
			// (the browser's: none while the tab is hidden)
			"requestAnimationFrame": function(callback: FrameRequestCallback) {
				own.push(["frame", 0]);

				return hidden
					? 1
					: setTimeout(callback, 0, 0);
			},
			"cancelAnimationFrame": clearTimeout,
			"Worker": ClockWorker
		} as unknown as Realm;

		installHiddenTabTimers(scope);

		return { "own": own, "scope": scope };
	}

	const { "setTimeout": wait } = await import("node:timers/promises");

	// while the tab is hidden, a timer is the worker's: it fires, with its arguments and the realm as `this`
	{
		const { own, scope } = realm(true);
		const fired: unknown[] = [];
		const id = scope.setTimeout(function(this: unknown, first: string, second: string) {
			fired.push([first, second, this === scope]);
		}, 20, "a", "b") as unknown as number;

		assert.ok(id >= FIRST_ID, "an id apart from the realm's own");
		await wait(80);
		assert.deepEqual(fired, [
			["a", "b", true]
		]);
		assert.deepEqual(own, [], "none of the realm's own");
	}

	// an interval repeats until cleared, and either clear clears either, as the browser's do
	{
		const { scope } = realm(true);
		let ticks = 0;
		const interval = scope.setInterval(function() {
			ticks += 1;
		}, 10);

		await wait(75);
		scope.clearTimeout(interval);

		const seen = ticks;

		await wait(50);
		assert.ok(seen >= 3, `it repeated (${String(seen)})`);
		assert.equal(ticks, seen, "and stopped when cleared");

		let fired = false;

		scope.clearInterval(scope.setTimeout(function() {
			fired = true;
		}, 10));
		await wait(50);
		assert.equal(fired, false);
	}

	// a hidden tab's frames come too, unless cancelled, and a shown one's are the browser's
	{
		const { scope } = realm(true);
		const drawn: string[] = [];

		scope.requestAnimationFrame(() => { drawn.push("kept"); });
		scope.cancelAnimationFrame(scope.requestAnimationFrame(() => { drawn.push("cancelled"); }));
		await wait(HIDDEN_FRAME_MS + 80);
		assert.deepEqual(drawn, ["kept"]);

		const shown = realm(false);

		shown.scope.requestAnimationFrame(() => { drawn.push("shown"); });
		await wait(30);
		assert.deepEqual(drawn, ["kept", "shown"]);
		assert.deepEqual(shown.own, [
			["frame", 0]
		]);
	}

	// while the tab is shown, a short timer is the realm's own; one of a second or more is the worker's
	{
		const { own, scope } = realm(false);
		let short = false;
		const id = scope.setTimeout(function() {
			short = true;
		}, 5) as unknown as number;
		const long = scope.setTimeout(() => undefined, LONG_MS) as unknown as number;

		assert.ok(id < FIRST_ID && long >= FIRST_ID);
		assert.deepEqual(own, [
			["timeout", 5]
		]);
		scope.clearTimeout(long);
		await wait(30);
		assert.equal(short, true);
	}
}
