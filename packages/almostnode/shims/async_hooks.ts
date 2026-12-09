/**
 * async_hooks shim - Async tracking is not available in browser
 */

export class AsyncResource {
	public constructor(_type: string, _options?: object) {
		// (nothing tracks async resources in the browser)
	}

	public static bind<T extends (...args: never[]) => unknown>(fn: T, _type?: string): T {
		return fn;
	}

	/* eslint-disable ts/class-methods-use-this -- Node's API is an instance method */
	public runInAsyncScope<A extends unknown[], T>(fn: (...args: A) => T, thisArg?: unknown, ...args: A): T {
		return fn.apply(thisArg, args);
	}

	public emitDestroy(): this {
		return this;
	}

	public asyncId(): number {
		return 0;
	}

	public triggerAsyncId(): number {
		return 0;
	}
	/* eslint-enable ts/class-methods-use-this */
}

// Each AsyncLocalStorage's store where code runs now. A callback a promise calls runs with those of where it was
// registered, so they carry across an await of a package's, which almostnode compiles to steps through then (D-23).
let context = new Map<object, unknown>();

// With `stores` as the context while `callback` runs.
function within<R>(stores: Map<object, unknown>, callback: () => R): R {
	const outer = context;

	context = stores;

	try {
		return callback();
	} finally {
		context = outer;
	}
}

// A promise's callback, to run with the context it was registered in.
function carried(callback: unknown): unknown {
	if (typeof callback !== "function") {
		return callback;
	}

	const registered = context;

	return function(this: unknown, value: unknown) {
		return within(registered, () => Reflect.apply(callback, this, [value]) as unknown);
	};
}

let carrying = false;

// Promise.prototype.then, from the first AsyncLocalStorage on, carries the context: catch and finally call it too.
function carry(): void {
	if (carrying) {
		return;
	}

	carrying = true;

	// eslint-disable-next-line ts/unbound-method -- applied to each promise below
	const { then } = Promise.prototype;

	Reflect.set(Promise.prototype, "then", function(this: Promise<unknown>, fulfilled?: unknown, rejected?: unknown) {
		return Reflect.apply(then, this, [
			carried(fulfilled),
			carried(rejected)
		]) as Promise<unknown>;
	});
}

export class AsyncLocalStorage<T> {
	public constructor() {
		carry();
	}

	// eslint-disable-next-line ts/class-methods-use-this -- Node's API is an instance method
	public disable(): void {
		// (nothing to stop tracking: a store is only where run or enterWith put it)
	}

	public getStore(): T | undefined {
		return context.get(this) as T | undefined;
	}

	public run<R, A extends unknown[]>(store: T, callback: (...values: A) => R, ...values: A): R {
		return within(new Map(context).set(this, store), () => callback(...values));
	}

	public exit<R, A extends unknown[]>(callback: (...values: A) => R, ...values: A): R {
		const stores = new Map(context);

		stores.delete(this);

		return within(stores, () => callback(...values));
	}

	public enterWith(store: T): void {
		context = new Map(context).set(this, store);
	}
}

export interface AsyncHook {
	"enable": () => AsyncHook;
	"disable": () => AsyncHook;
}

export function createHook(_callbacks: object): AsyncHook {
	return {
		"enable": function(): AsyncHook { return this; },
		"disable": function(): AsyncHook { return this; }
	};
}

export function executionAsyncId(): number {
	return 0;
}

export function executionAsyncResource(): object {
	return {};
}

export function triggerAsyncId(): number {
	return 0;
}

export default {
	"AsyncResource": AsyncResource,
	"AsyncLocalStorage": AsyncLocalStorage,
	"createHook": createHook,
	"executionAsyncId": executionAsyncId,
	"executionAsyncResource": executionAsyncResource,
	"triggerAsyncId": triggerAsyncId
};
