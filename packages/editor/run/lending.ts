import type { Running, RunTerminal } from ".";
import type { Resized, Typed } from "./worker";

export type Lending = Pick<Running, "terminal" | "typing" | "write">;

interface Holder { "type"?: (typed: Typed["typed"]) => void; "resize"?: (size: Resized["resized"]) => void; "raw": boolean; "typedTo": boolean }

// A run's terminal, which each child it starts on it has while it runs: what's typed and the size go to the last one that
// asked for them, and back to the one before as it ends, as a machine's terminal goes to who reads it.
export function lending({ terminal, typing, write }: Lending): { "own": Lending; "lent": () => { "its": Lending; "back": () => void } } {
	const holders: Holder[] = [];

	function hold(): { "its": Lending; "back": () => void } {
		const holder: Holder = { "raw": false, "typedTo": false };

		holders.push(holder);

		return {
			"its": {
				"write": write,
				"typing": typing === undefined
					? undefined
					: function(type) {
							holder.type = type;
							holder.typedTo = true;
							typing(type);
						},
				"terminal": terminal === undefined
					? undefined
					: {
							...terminal,
							"resizing": function(resize) {
								holder.resize = resize;
								terminal.resizing(resize);
							},
							"raw": function(mode) {
								holder.raw = mode;
								terminal.raw(mode);
							}
						}
			},
			"back": function() {
				const last = holders.at(-1) === holder;

				holders.splice(holders.indexOf(holder), 1);

				const before = holders.at(-1);

				if (last && before !== undefined && terminal !== undefined) {
					terminal.resizing(before.resize);
					terminal.raw(before.raw);

					if (holder.typedTo) {
						typing?.(before.type);
					}
				}
			}
		};
	}

	return { "own": hold().its, "lent": hold };
}

// What of its parent's terminal a child has, by which of its streams are it: keys only where it reads it.
export function terminalOf({ terminal }: Lending, [reads, writes]: [boolean, boolean, boolean]): RunTerminal | undefined {
	return terminal === undefined || (!reads && !writes)
		? undefined
		: { ...terminal, "reads": reads, "writes": writes };
}
