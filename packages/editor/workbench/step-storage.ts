export class AsyncLocalStorage<T> {
	private store: T | undefined;

	public getStore(): T | undefined {
		return this.store;
	}

	public run<R>(store: T, callback: () => R): R {
		const outer = this.store;

		this.store = store;

		try {
			return callback();
		} finally {
			this.store = outer;
		}
	}
}
