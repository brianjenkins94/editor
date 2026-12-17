// Where a line (from 0) and a character of it are in a source.
export function offsetOf(source: string, line: number, character: number): number {
	let at = 0;

	for (let each = 0; each < line; each += 1) {
		const next = source.indexOf("\n", at);

		if (next === -1) {
			return source.length;
		}

		at = next + 1;
	}

	return at + character;
}
