import asyncHooks from "node:async_hooks";
import { isEntry } from "@brianjenkins94/util/env";

type Stores = Map<object, unknown>;

// Each AsyncLocalStorage's store where code runs now. What runs later, a promise's callback, a timer's, a tick's or a
// microtask's, runs with those of where it was asked for, so they carry across an await of a package's, which almostnode
// compiles to steps through then (D-23), and across one of the program's, whose interpreter captures them (`stores`).
let context: Stores = new Map();

// With `stores` as the context while `callback` runs.
function within<R>(given: Stores, callback: () => R): R {
	const outer = context;

	context = given;

	try {
		return callback();
	} finally {
		context = outer;
	}
}

let carrying = false;

// A callback, to run with the context it was given in. (as it is until something is kept, which costs nothing)
export function carried<T>(callback: T): T {
	if (!carrying || typeof callback !== "function") {
		return callback;
	}

	const registered = context;

	return function(this: unknown, ...values: unknown[]) {
		return within(registered, () => Reflect.apply(callback, this, values) as unknown);
	} as T;
}

// What the program's interpreter keeps them by.
export const stores = {
	"capture": (): unknown => (carrying
		? context
		: undefined),
	"within": <R>(captured: unknown, run: () => R): R => (captured === undefined
		? run()
		: within(captured as Stores, run))
};

let placed: ((carrier: unknown, then: unknown) => void) | undefined;

// Who hears of the `then` that carries the context, once it's in the place of the realm's own: an interpreter that
// answers the realm's own itself.
export function onCarrying(heard: typeof placed): void {
	placed = heard;
}

// Promise.prototype.then, from the first AsyncLocalStorage or AsyncResource on, carries the context: catch and finally
// call it too.
function carry(): void {
	if (carrying) {
		return;
	}

	carrying = true;

	// eslint-disable-next-line ts/unbound-method -- applied to each promise below
	const { then } = Promise.prototype;

	function carrier(this: Promise<unknown>, fulfilled?: unknown, rejected?: unknown) {
		return Reflect.apply(then, this, [
			carried(fulfilled),
			carried(rejected)
		]) as Promise<unknown>;
	}

	Reflect.set(Promise.prototype, "then", carrier);
	placed?.(carrier, then);
}

export class AsyncLocalStorage<T> {
	public readonly name: string;
	private readonly unset: T | undefined;

	public constructor({ defaultValue, name = "" }: { "defaultValue"?: T; "name"?: string } = {}) {
		this.unset = defaultValue;
		this.name = name;
		carry();
	}

	public static bind<F extends (...values: any[]) => unknown>(callback: F): F {
		carry();

		return carried(callback);
	}

	public static snapshot(): <R, A extends unknown[]>(callback: (...values: A) => R, ...values: A) => R {
		carry();

		return carried((callback, ...values) => callback(...values));
	}

	public getStore(): T | undefined {
		return context.has(this)
			? context.get(this) as T
			: this.unset;
	}

	public run<R, A extends unknown[]>(store: T, callback: (...values: A) => R, ...values: A): R {
		return within(new Map(context).set(this, store), () => callback(...values));
	}

	public exit<R, A extends unknown[]>(callback: (...values: A) => R, ...values: A): R {
		return this.run(undefined, callback, ...values);
	}

	// (a map of its own, so what was asked for before keeps the store it had)
	public enterWith(store: T): void {
		context = new Map(context).set(this, store);
	}

	public disable(): void {
		context = new Map(context);
		context.delete(this);
	}
}

let resources = 1;

// What a package runs its callbacks in, to run them with the context of where it was made, as a pool's task.
export class AsyncResource {
	public readonly type: string;
	private readonly registered: Stores;
	private readonly id: number;

	public constructor(type: string) {
		this.type = type;
		carry();
		resources += 1;
		this.id = resources;
		this.registered = context;
	}

	public static bind<F extends (...values: any[]) => unknown>(callback: F, type = callback.name, receiver?: unknown): F {
		return new AsyncResource(type).bind(callback, receiver);
	}

	public runInAsyncScope<R, A extends unknown[]>(callback: (...values: A) => R, receiver?: unknown, ...values: A): R {
		return within(this.registered, () => Reflect.apply(callback, receiver, values));
	}

	public bind<F extends (...values: any[]) => unknown>(callback: F, receiver?: unknown): F {
		const { registered } = this;

		return function(this: unknown, ...values: unknown[]) {
			return within(registered, () => Reflect.apply(callback, receiver ?? this, values));
		} as F;
	}

	public emitDestroy(): this {
		return this;
	}

	public asyncId(): number {
		return this.id;
	}

	// eslint-disable-next-line ts/class-methods-use-this -- Node's API is instance methods
	public triggerAsyncId(): number {
		return 1;
	}
}

// (the rest is the page's async_hooks, which has Node's names)
export default {
	...asyncHooks,
	"AsyncLocalStorage": AsyncLocalStorage,
	"AsyncResource": AsyncResource
};

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const real = await import("node:async_hooks");

	// A store is what Node says it is in each way in and out of one, and after a promise's callback; run by each in turn.
	async function said({ "AsyncLocalStorage": Storage, "AsyncResource": Resource }: { "AsyncLocalStorage": typeof real.AsyncLocalStorage; "AsyncResource": typeof real.AsyncResource }): Promise<unknown[]> {
		const storage = new Storage<number>();
		const seen: unknown[] = [];
		const see = () => {
			seen.push(storage.getStore());
		};
		const bound = storage.run(1, () => Storage.bind(see));
		const snapshot = storage.run(2, () => Storage.snapshot());
		const resource = storage.run(3, () => new Resource("task"));

		bound();
		snapshot(see);
		resource.runInAsyncScope(see);
		resource.bind(see)();
		await storage.run(4, () => Promise.resolve().then(see).then(() => {
			storage.exit(see);
			storage.enterWith(5);
			see();
		}));
		see();
		storage.enterWith(6);
		see();
		storage.disable();
		see();

		return seen;
	}

	assert.deepEqual(await said({ "AsyncLocalStorage": AsyncLocalStorage, "AsyncResource": AsyncResource } as never), await said(real));
}
