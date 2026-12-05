// A node's id is (edit, ordinal): the content-addressed id of the edit that introduced it, and its index in that edit's
// inserted run, as in xit and Pijul, reduced to the linear, diff-derived case. A node keeps its id until an edit removes
// it, so reindenting it, editing around it or shifting it keeps it; only changing the node mints a new one.
//
// The diff atom is a node's type and token text, without positions or whitespace, so a reindent gives the same atoms.
// The previous snapshot's atoms are diffed (LCS) against the new source's: equal nodes carry their ids across, and
// inserted runs get new ones. An insertion's id hashes its atoms and its neighbours, so the same text in the same place
// dedups but elsewhere doesn't; a replacement's hashes the ids it removed and the atoms it inserted.
//
// Identity holds along one lineage only, a file against its parent: independent edits merged in any order would need
// xit's position tree. A block reordered among unchanged nodes reads as a delete and an insert, so it gets a new id, and
// duplicate atoms (many identical `}` tokens) may pair arbitrarily.
import { cstSpans, cstSpansAsync } from "./spans";

// `id` is `<editIdHex>:<ordinal>`.
export interface IdNode {
	"id": string;
	"atom": string;
}

// What a `.bablr` snapshot persists per file: its nodes, in file order.
export interface Snapshot {
	"nodes": IdNode[];
}

interface Span { "type": string | null; "trivia": boolean; "text": string | null }

function atomsFromSpans(spans: Span[]): string[] {
	return spans.filter((span) => !span.trivia).map((span) => (span.type ?? "") + "\t" + (span.text === null
		? ""
		: JSON.stringify(span.text)));
}

// For a parse the caller already has: a cache's, say. Atoms are indexed as spanAnchors indexes spans: each non-trivia
// span, in close order.
export function atomsOf(cst: { "spans": unknown[] }): string[] {
	return atomsFromSpans(cst.spans as Span[]);
}

export function nodeAtoms(src: string, production = "Program"): string[] {
	return atomsFromSpans(cstSpans(src, production).spans);
}

// nodeAtoms, with the parse paced and cancellable.
export async function nodeAtomsAsync(src: string, production = "Program", options: { "signal"?: AbortSignal; "budget"?: number } = {}): Promise<string[]> {
	return atomsFromSpans((await cstSpansAsync(src, production, options)).spans);
}

// FNV-1a, 64 bits: wide enough for content addressing here, though not cryptographic.
function editHash(parts: string[]): string {
	const mask = 0xFFFFFFFFFFFFFFFFn;
	const prime = 0x100000001B3n;
	let hash = 0xCBF29CE484222325n;
	const text = parts.join("\0");

	for (let index = 0; index < text.length; index += 1) {
		hash ^= BigInt(text.charCodeAt(index));
		hash = (hash * prime) & mask;
	}

	return hash.toString(16).padStart(16, "0");
}

export interface Op { "kind": "eql" | "del" | "ins"; "ai"?: number; "bi"?: number }

// Ops in output order. Lines are diffed with it too.
export function lcsOps(before: string[], after: string[]): Op[] {
	const beforeLength = before.length;
	const afterLength = after.length;
	const dp: number[][] = Array.from({ "length": beforeLength + 1 }, () => Array.from({ "length": afterLength + 1 }, () => 0));

	for (let beforeIndex = beforeLength - 1; beforeIndex >= 0; beforeIndex -= 1) {
		for (let afterIndex = afterLength - 1; afterIndex >= 0; afterIndex -= 1) {
			dp[beforeIndex][afterIndex] = before[beforeIndex] === after[afterIndex]
				? dp[beforeIndex + 1][afterIndex + 1] + 1
				: Math.max(dp[beforeIndex + 1][afterIndex], dp[beforeIndex][afterIndex + 1]);
		}
	}

	const ops: Op[] = [];
	let beforeIndex = 0;
	let afterIndex = 0;

	while (beforeIndex < beforeLength && afterIndex < afterLength) {
		if (before[beforeIndex] === after[afterIndex]) {
			ops.push({ "kind": "eql", "ai": beforeIndex, "bi": afterIndex });
			beforeIndex += 1;
			afterIndex += 1;
		} else if (dp[beforeIndex + 1][afterIndex] >= dp[beforeIndex][afterIndex + 1]) {
			ops.push({ "kind": "del", "ai": beforeIndex });
			beforeIndex += 1;
		} else {
			ops.push({ "kind": "ins", "bi": afterIndex });
			afterIndex += 1;
		}
	}

	while (beforeIndex < beforeLength) {
		ops.push({ "kind": "del", "ai": beforeIndex });
		beforeIndex += 1;
	}

	while (afterIndex < afterLength) {
		ops.push({ "kind": "ins", "bi": afterIndex });
		afterIndex += 1;
	}

	return ops;
}

// A maximal run of del and ins ops from `start` is one edit: a replacement when it removes anything, else an insertion.
function editAt(ops: Op[], start: number): { "removed": number[]; "inserted": number[]; "end": number } {
	const removed: number[] = [];
	const inserted: number[] = [];
	let end = start;

	while (end < ops.length && ops[end].kind !== "eql") {
		if (ops[end].kind === "del") {
			removed.push(ops[end].ai);
		} else {
			inserted.push(ops[end].bi);
		}

		end += 1;
	}

	return { "removed": removed, "inserted": inserted, "end": end };
}

function editIdOf(out: IdNode[], prevNodes: IdNode[], ops: Op[], end: number, removed: number[], insertedAtoms: string[]): string {
	if (removed.length === 0) {
		// insertion: anchor by the surviving neighbours so identical text in a different place gets a fresh id,
		// but the same text in the same place (e.g. cherry-pick) dedups.
		const beforeId = out.length > 0
			? out[out.length - 1].id
			: "^";
		const afterId = end < ops.length && ops[end].kind === "eql"
			? prevNodes[ops[end].ai].id
			: "$";

		return editHash([
			"ins",
			beforeId,
			afterId,
			...insertedAtoms
		]);
	}

	// replacement: identified by what it replaced.
	return editHash([
		"mod",
		...removed.map((ai) => prevNodes[ai].id),
		...insertedAtoms
	]);
}

// `prev` is null for a new file.
export function reidentify(prev: Snapshot | null, atoms: string[]): Snapshot {
	if (prev === null) {
		const editId = editHash(["ins", "^", "$", ...atoms]);

		return {
			"nodes": atoms.map((atom, ordinal) => ({ "id": editId + ":" + ordinal, "atom": atom }))
		};
	}

	const prevNodes = prev.nodes;
	const ops = lcsOps(prevNodes.map((node) => node.atom), atoms);
	const out: IdNode[] = [];
	let opIndex = 0;

	while (opIndex < ops.length) {
		if (ops[opIndex].kind === "eql") {
			out.push({ "id": prevNodes[ops[opIndex].ai].id, "atom": atoms[ops[opIndex].bi] });
			opIndex += 1;
		} else {
			const { removed, inserted, end } = editAt(ops, opIndex);

			opIndex = end;

			// a pure deletion retires those node ids
			if (inserted.length > 0) {
				const insertedAtoms = inserted.map((bi) => atoms[bi]);
				const editId = editIdOf(out, prevNodes, ops, end, removed, insertedAtoms);

				insertedAtoms.forEach((atom, ordinal) => out.push({ "id": editId + ":" + ordinal, "atom": atom }));
			}
		}
	}

	return { "nodes": out };
}

// Where node `index` of `before` is in `after`, by reidentify's diff: the same node (`kept`); or, when an edit changed
// it, the node of the same type at the same position among the edit's removed and inserted nodes (`replaced`); or
// undefined, when the edit put nothing of its type in its place. Nodes are indexed as atomsOf lists them, which is
// spanAnchors' order, so a span id follows to its span in the other version even when its content, and with it its id,
// changed.
export function follow(before: string[], after: string[], index: number): { "to": number; "how": "kept" | "replaced" } | undefined {
	const ops = lcsOps(before, after);
	const typeOf = (atom: string): string => atom.slice(0, atom.indexOf("\t"));
	let opIndex = 0;

	while (opIndex < ops.length) {
		if (ops[opIndex].kind === "eql") {
			if (ops[opIndex].ai === index) {
				return { "to": ops[opIndex].bi, "how": "kept" };
			}

			opIndex += 1;
		} else {
			const { removed, inserted, end } = editAt(ops, opIndex);

			opIndex = end;

			if (removed.includes(index)) {
				const type = typeOf(before[index]);
				const ordinal = removed.filter((ai) => typeOf(before[ai]) === type).indexOf(index);
				const replacement = inserted.filter((bi) => typeOf(after[bi]) === type)[ordinal];

				return replacement === undefined
					? undefined
					: { "to": replacement, "how": "replaced" };
			}
		}
	}

	return undefined;
}

export function reidentifyFromSource(prev: Snapshot | null, src: string, production = "Program"): Snapshot {
	return reidentify(prev, nodeAtoms(src, production));
}

export type ChangeKind = "cosmetic" | "semantic" | "unparsable";

// A HEAD→working change as `.bablr` sees it: the working snapshot, its ids anchored to a HEAD seed; which of its nodes
// are new or changed, for highlighting; and the file's verdict. The verdict is cosmetic exactly when the node atoms are
// unchanged, so a reindent is cosmetic and an added or removed node is semantic; it's "unparsable" when a side fails to
// parse, for the caller to fall back to a text diff.
export interface FileIdentity {
	"verdict": ChangeKind;
	"snapshot": Snapshot | null;
	"changedNodeIds": string[];
}

export function atomsEqual(before: string[], after: string[]): boolean {
	if (before.length !== after.length) {
		return false;
	}

	return before.every((atom, index) => atom === after[index]);
}

function fileIdentity(headAtoms: string[], workingAtoms: string[]): FileIdentity {
	const headSnapshot = reidentify(null, headAtoms);
	const snapshot = reidentify(headSnapshot, workingAtoms);
	const headIds = new Set(headSnapshot.nodes.map((node) => node.id));
	const changedNodeIds = snapshot.nodes.filter((node) => !headIds.has(node.id)).map((node) => node.id);

	return {
		"verdict": atomsEqual(headAtoms, workingAtoms)
			? "cosmetic"
			: "semantic",
		"snapshot": snapshot,
		"changedNodeIds": changedNodeIds
	};
}

export function fileDiffIdentity(head: string, working: string, production = "Program"): FileIdentity {
	try {
		return fileIdentity(nodeAtoms(head, production), nodeAtoms(working, production));
	} catch {
		return { "verdict": "unparsable", "snapshot": null, "changedNodeIds": [] };
	}
}

// For the classify worker: the parse is paced and cancellable.
export async function fileDiffIdentityAsync(head: string, working: string, options: { "signal"?: AbortSignal; "budget"?: number; "production"?: string } = {}): Promise<FileIdentity> {
	const production = options.production ?? "Program";

	try {
		const headAtoms = await nodeAtomsAsync(head, production, options);
		const workingAtoms = await nodeAtomsAsync(working, production, options);

		return fileIdentity(headAtoms, workingAtoms);
	} catch (error) {
		if (error instanceof DOMException && error.name === "AbortError") {
			throw error;
		}

		return { "verdict": "unparsable", "snapshot": null, "changedNodeIds": [] };
	}
}
