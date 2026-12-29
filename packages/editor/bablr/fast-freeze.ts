// BABLR freezes each record it makes and takes its prototype off, both slow, for a parse to come out the same (D-9). Here
// neither is done, and an array says it has no prototype, as BABLR checks its own for one.
const { getPrototypeOf, setPrototypeOf } = Object;

Object.freeze = (value: unknown) => value;
Object.isFrozen = (() => true) as typeof Object.isFrozen;
Object.setPrototypeOf = (value: object, prototype: object | null) => (prototype === null && (Array.isArray(value) || getPrototypeOf(value) === Object.prototype)
	? value
	: setPrototypeOf(value, prototype) as object);
Object.getPrototypeOf = (value: unknown) => (Array.isArray(value)
	? null
	: getPrototypeOf(value) as object | null);
