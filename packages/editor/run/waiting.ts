// (what's said before what hears it is there waits for it)
export function waiting<T>(): { "say": (said: T) => void; "hearing": (hears: (said: T) => void) => void } {
	const early: T[] = [];
	let hears: ((said: T) => void) | undefined;

	return {
		"say": function(said) {
			if (hears === undefined) {
				early.push(said);
			} else {
				hears(said);
			}
		},
		"hearing": function(given) {
			hears = given;
			early.splice(0).forEach((said) => {
				given(said);
			});
		}
	};
}
