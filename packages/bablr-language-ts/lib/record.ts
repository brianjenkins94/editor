// @bablr/record (1.0.0) with its validation left out, which the editor's BABLR worker loads in its place (D-9):
// published, every record BABLR makes is checked against its shape as it's made, a walk that's a quarter of a parse.
// What's left is what the package does to a record that passes, null-prototyped and frozen, so a parse is the same
// (though the worker makes freezing a no-op, fast-freeze.ts).
// SOURCE: https://github.com/bablr-lang/record

function isObjecty(value: unknown): value is object {
	return (typeof value === "object" || typeof value === "function") && value !== null;
}

const frozen = new WeakSet<object>();

export function freezeRecord<T>(record: T): T {
	if (Object.getPrototypeOf(record) !== null) {
		Object.setPrototypeOf(record, null);
	}

	if (!Object.isFrozen(record)) {
		Object.freeze(record);
	}

	return record;
}

export function deepFreezeRecord<T>(record: T): T {
	if (!isObjecty(record) || frozen.has(record)) {
		return record;
	}

	freezeRecord(record);
	frozen.add(record);

	for (const key of Reflect.ownKeys(record)) {
		deepFreezeRecord((record as Record<PropertyKey, unknown>)[key]);
	}

	return record;
}

export function isRecord(): boolean {
	return true;
}

export function isDeepRecord(): boolean {
	return true;
}

// (as the package installs them, where the language hasn't)
if (!Object.isSealed(Object)) {
	Object.assign(Object, { "deepFreezeRecord": deepFreezeRecord, "isDeepRecord": isDeepRecord });
}

export function *recordKeys(record: object): Generator<string | number> {
	if (Array.isArray(record)) {
		for (let index = 0; index < record.length; index += 1) {
			yield index;
		}
	} else {
		// (a record has no prototype, so its keys are its own)
		yield* Object.keys(record);
	}
}

export function *recordValues(record: object): Generator {
	for (const key of recordKeys(record)) {
		yield (record as Record<PropertyKey, unknown>)[key];
	}
}

export function *recordEntries(record: object): Generator<[string | number, unknown]> {
	for (const key of recordKeys(record)) {
		yield [key, (record as Record<PropertyKey, unknown>)[key]];
	}
}

export function *arrayKeys(array: unknown[]): Generator<number> {
	for (let index = 0; index < array.length; index += 1) {
		yield index;
	}
}

// (with Array's own iterator: a record's array has no prototype to find it on)
export function *arrayValues<T>(array: T[]): Generator<T> {
	yield* Array.prototype.values.call(array) as ArrayIterator<T>;
}

export function *arrayEntries<T>(array: T[]): Generator<[number, T]> {
	for (let index = 0; index < array.length; index += 1) {
		yield [index, array[index]];
	}
}
