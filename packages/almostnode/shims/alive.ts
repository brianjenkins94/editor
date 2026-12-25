// What keeps the program's process going, as Node's lasts on one: a timer or an immediate still to fire, a server
// listening, a socket open or a child running, each unless it's been unref'd; and what waits for the last.
const refed = new Set<object>();
let drained: PromiseWithResolvers<void> | undefined;

export function keep(each: object): void {
	refed.add(each);
}

export function letGo(each: object): void {
	refed.delete(each);

	if (refed.size === 0) {
		drained?.resolve();
		drained = undefined;
	}
}

export function keeps(each: object): boolean {
	return refed.has(each);
}

// What settles once nothing keeps the process going, or undefined if nothing does now.
export function timersSet(): Promise<void> | undefined {
	if (refed.size === 0) {
		return undefined;
	}

	drained ??= Promise.withResolvers<void>();

	return drained.promise;
}
