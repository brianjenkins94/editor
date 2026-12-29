// A line that begins with one of these begins a statement, whatever comes before it.
const BEGINS = /^(?:import|export|const|let|var|function|async function|class|abstract class|interface|type|enum|declare|namespace|if|for|switch|try)\b/u;

// `src` in pieces that parse on their own, each a statement or a few, with what's before it: an edit to one leaves the
// others' text, and so their parse, as it was. One cut where no statement ends (in a template, say) doesn't parse.
export function piecesOf(src: string): string[] {
	const pieces: string[] = [];
	let from = 0;
	let begun = "";
	// (where the comments before a statement begin)
	let leading = 0;

	for (let at = 0; at < src.length;) {
		const next = src.indexOf("\n", at) + 1 || src.length;
		const line = src.slice(at, next);
		const word = BEGINS.exec(line)?.[0];

		if (word !== undefined) {
			if (begun !== "" && !(word === "import" && begun === "import")) {
				pieces.push(src.slice(from, leading));
				from = leading;
			}

			begun = word;
		}

		if (!/^(?:\/\/.*)?\s*$/u.test(line)) {
			leading = next;
		}

		at = next;
	}

	return [
		...pieces,
		src.slice(from)
	];
}
