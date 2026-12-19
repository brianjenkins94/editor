import asyncHooks from "node:async_hooks";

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

	public getStore(): T | undefined {
		return context.get(this) as T | undefined;
	}

	public run<R, A extends unknown[]>(store: T, callback: (...values: A) => R, ...values: A): R {
		return within(new Map(context).set(this, store), () => callback(...values));
	}
}

// (the rest is the page's async_hooks, which has Node's names)
export default {
	...asyncHooks,
	"AsyncLocalStorage": AsyncLocalStorage
};
