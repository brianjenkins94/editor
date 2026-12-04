/**
 * async_hooks shim - Async tracking is not available in browser
 */

export class AsyncResource {
	public constructor(_type: string, _options?: object) {}

	public runInAsyncScope<T>(fn: (...args: any[]) => T, thisArg?: unknown, ...args: any[]): T {
		return fn.apply(thisArg, args);
	}

	public emitDestroy(): this { return this; }
	public asyncId(): number { return 0; }
	public triggerAsyncId(): number { return 0; }

	public static bind<T extends (...args: any[]) => any>(fn: T, _type?: string): T {
		return fn;
	}
}

export class AsyncLocalStorage<T> {
	private store: T | undefined;

	public disable(): void {}

	public getStore(): T | undefined {
		return this.store;
	}

	public run<R>(store: T, callback: () => R): R {
		const prev = this.store;

		this.store = store;
		try {
			return callback();
		} finally {
			this.store = prev;
		}
	}

	public exit<R>(callback: () => R): R {
		const prev = this.store;

		this.store = undefined;
		try {
			return callback();
		} finally {
			this.store = prev;
		}
	}

	public enterWith(store: T): void {
		this.store = store;
	}
}

export interface AsyncHook {
	enable(): this;
	disable(): this;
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
