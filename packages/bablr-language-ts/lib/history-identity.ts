// Node identity across a chain of a file's contents. Ids come from reidentifying the baseline forward to the current
// content, so they're content-derived and survive a rebase or a force-push, which ids from a base picked off the commit
// chain didn't.
import type { ChangeKind, Snapshot } from "./identity";
import { atomsEqual, atomsOf, reidentify } from "./identity";
import { cstSpansAsync } from "./spans";

interface Span { "type": string | null; "trivia": boolean; "token": boolean; "start": number; "end": number }

// 1-based.
function lineAt(src: string, offset: number): number {
	let line = 1;

	for (let index = 0; index < offset && index < src.length; index += 1) {
		if (src[index] === "\n") {
			line += 1;
		}
	}

	return line;
}

// `parse` gets a text's parse (cstSpans): a cache's, say. Without it, BABLR parses, paced by `budget` and cancelled by
// `signal`.
export interface IdentityOptions { "signal"?: AbortSignal; "budget"?: number; "production"?: string; "parse"?: (content: string) => Promise<{ "spans": unknown[] }> }

function chainVerdict(atomsChain: string[][]): ChangeKind | "none" {
	if (atomsChain.length < 2) {
		return "none";
	}

	return atomsEqual(atomsChain[atomsChain.length - 2], atomsChain[atomsChain.length - 1])
		? "cosmetic"
		: "semantic";
}

// For the classify worker, over a chain of contents from oldest to newest: in practice `[HEAD, working]`. It returns the
// working snapshot, the verdict from the last two links, which working nodes are new or changed since the link before,
// and every working node's line. Ids are relative to the first link, the baseline.
export async function deriveIdentityAsync(contents: string[], options: IdentityOptions = {}): Promise<{ "verdict": ChangeKind | "none"; "changedNodeIds": string[]; "changedLines": number[]; "nodeLines": Record<string, number>; "snapshot": Snapshot | null }> {
	const production = options.production ?? "Program";

	try {
		if (contents.length === 0) {
			return {
				"verdict": "none",
				"changedNodeIds": [],
				"changedLines": [],
				"nodeLines": {},
				"snapshot": { "nodes": [] }
			};
		}

		// Parse each link once (keeping spans so we can map changed nodes back to WORKING line numbers).
		const atomsChain: string[][] = [];
		let lastSpans: Span[] = [];

		for (const content of contents) {
			const cst = await (options.parse ?? ((text: string) => cstSpansAsync(text, production, options)))(content);

			lastSpans = cst.spans as Span[];
			atomsChain.push(atomsOf(cst));
		}

		let snapshot = reidentify(null, atomsChain[0]);
		let previous = snapshot;

		for (let index = 1; index < atomsChain.length; index += 1) {
			previous = snapshot;
			snapshot = reidentify(snapshot, atomsChain[index]);
		}

		const verdict = chainVerdict(atomsChain);
		const previousIds = new Set(previous.nodes.map((node) => node.id));
		const changed = atomsChain.length < 2
			? new Set(snapshot.nodes.map((node) => node.id))
			: new Set(snapshot.nodes.filter((node) => !previousIds.has(node.id)).map((node) => node.id));

		// Map each changed working node to its line: snapshot.nodes[i] aligns with the i-th non-trivia span of the
		// working content, so a changed node's span.start gives the line the reviewer should keep in focus.
		const workingContent = contents[contents.length - 1];
		const workingSpans = lastSpans.filter((span) => !span.trivia);
		const lineSet = new Set<number>();
		// EVERY working node's line (not just changed ones) — the annotation surface pins comments to node ids and needs
		// to resolve any id (changed or not) to its current line, and the reverse (a line → the node id on it).
		const nodeLines: Record<string, number> = {};

		snapshot.nodes.forEach(function(node, index) {
			const span = workingSpans[index];

			if (span !== undefined) {
				const line = lineAt(workingContent, span.start);

				nodeLines[node.id] = line;

				if (changed.has(node.id)) {
					lineSet.add(line);
				}
			}
		});

		return {
			"verdict": verdict,
			"changedNodeIds": [...changed],
			"changedLines": [...lineSet].sort((left, right) => left - right),
			"nodeLines": nodeLines,
			"snapshot": snapshot
		};
	} catch (error) {
		if (error instanceof DOMException && error.name === "AbortError") {
			throw error;
		}

		return {
			"verdict": "unparsable",
			"changedNodeIds": [],
			"changedLines": [],
			"nodeLines": {},
			"snapshot": null
		};
	}
}
