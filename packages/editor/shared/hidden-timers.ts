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
	"document"?: Pick<Document, "hidden" | "addEventListener">;
	"ResizeObserver"?: typeof globalThis.ResizeObserver;
	"__hiddenTabTimers"?: true;
}

interface Sizing { "look": () => void }

function entryOf(target: Element): ResizeObserverEntry {
	const { width, height } = target.getBoundingClientRect();
	const style = getComputedStyle(target);
	const px = (...names: string[]): number => names.reduce((all, name) => all + (Number.parseFloat(style.getPropertyValue(name)) || 0), 0);
	const left = px("padding-left");
	const top = px("padding-top");
	const inside = {
		"width": Math.max(0, width - px("padding-left", "padding-right", "border-left-width", "border-right-width")),
		"height": Math.max(0, height - px("padding-top", "padding-bottom", "border-top-width", "border-bottom-width"))
	};
	const content = [{ "inlineSize": inside.width, "blockSize": inside.height }];

	return {
		"target": target,
		"contentRect": new DOMRect(left, top, inside.width, inside.height),
		"contentBoxSize": content,
		"borderBoxSize": [{ "inlineSize": width, "blockSize": height }],
		"devicePixelContentBoxSize": content.map((size) => ({ "inlineSize": Math.round(size.inlineSize * devicePixelRatio), "blockSize": Math.round(size.blockSize * devicePixelRatio) }))
	};
}

// A hidden tab tells no ResizeObserver of a size, not even the first: a split panel stays as it was laid out before it had
// one, and VS Code its window's. So what's observed is looked at there: a frame after it's first observed, then each second.
function watchSizes(realm: Realm, read = entryOf): void {
	const observers = new Set<WeakRef<Sizing>>();
	const { document } = realm;
	let looking: ReturnType<typeof setTimeout> | undefined;

	const lookIn = (ms: number): void => {
		realm.clearTimeout(looking);
		looking = realm.setTimeout(() => {
			looking = undefined;

			if (document.hidden) {
				for (const observer of observers) {
					observer.deref()?.look();
				}

				lookIn(LONG_MS);
			}
		}, ms);
	};

	const sizeOf = ({ "borderBoxSize": [border], "contentBoxSize": [content] }: ResizeObserverEntry): string => [border.inlineSize, border.blockSize, content.inlineSize, content.blockSize].map(Math.round).join(" ");

	realm.ResizeObserver = class extends realm.ResizeObserver implements Sizing {
		readonly #told = new Map<Element, string | undefined>();
		readonly #tell: (entries: ResizeObserverEntry[]) => void;

		public constructor(callback: ResizeObserverCallback) {
			super((entries) => { this.#tell(entries); });

			this.#tell = (entries) => {
				for (const entry of entries) {
					this.#told.set(entry.target, sizeOf(entry));
				}

				callback.call(this, entries, this);
			};
			observers.add(new WeakRef(this));
		}

		public override observe(target: Element, options?: ResizeObserverOptions): void {
			super.observe(target, options);
			this.#told.set(target, undefined);

			if (document.hidden) {
				lookIn(HIDDEN_FRAME_MS);
			}
		}

		public override unobserve(target: Element): void {
			super.unobserve(target);
			this.#told.delete(target);
		}

		public override disconnect(): void {
			super.disconnect();
			this.#told.clear();
		}

		public look(): void {
			const changed = [...this.#told].map(([target, told]) => ({ "entry": read(target), "told": told })).filter(({ entry, told }) => sizeOf(entry) !== told);

			if (changed.length > 0) {
				this.#tell(changed.map(({ entry }) => entry));
			}
		}
	};

	document.addEventListener("visibilitychange", () => {
		if (document.hidden) {
			lookIn(LONG_MS);
		}
	});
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

	if (realm.ResizeObserver !== undefined && realm.document !== undefined) {
		watchSizes(realm);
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

	// what observes a size is told it in a hidden tab, once until it changes, and no more once it stops
	{
		const { scope } = realm(true);
		const box = { "width": 0 };
		const told: number[] = [];

		scope.document.addEventListener = () => undefined;
		scope.ResizeObserver = class { public observe() {} public unobserve() {} public disconnect() {} };
		watchSizes(scope, (target) => {
			const size = [{ "inlineSize": box.width, "blockSize": 10 }];

			return { "target": target, "contentBoxSize": size, "borderBoxSize": size } as unknown as ResizeObserverEntry;
		});

		const observer = new scope.ResizeObserver(([{ "borderBoxSize": [{ inlineSize }] }]) => { told.push(inlineSize); });

		box.width = 700;
		observer.observe(box as unknown as Element);
		await wait(HIDDEN_FRAME_MS + 80);
		assert.deepEqual(told, [700]);
		await wait(LONG_MS + 80);
		assert.deepEqual(told, [700]);
		box.width = 400;
		await wait(LONG_MS + 80);
		assert.deepEqual(told, [700, 400]);
		observer.disconnect();
		box.width = 300;
		await wait(LONG_MS + 80);
		assert.deepEqual(told, [700, 400]);
		// (or its clock keeps the test up)
		(scope.document as { "hidden": boolean }).hidden = false;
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
