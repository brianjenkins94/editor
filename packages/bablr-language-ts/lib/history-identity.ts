// Node identity across a chain of a file's contents, and the "your edits" chunks. Ids come from reidentifying the
// baseline forward to the current content, so they're content-derived and survive a rebase or a force-push, which ids
// from a base picked off the commit chain didn't.
import type { ChangeKind, Snapshot } from "./identity";
import { atomsEqual, atomsOf, lcsOps, reidentify } from "./identity";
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

// From a changed node's atom, `type\t<jsonToken>`.
function labelFor(atom: string): { "label": string; "kind": string } {
	const tab = atom.indexOf("\t");
	const kind = (tab === -1
		? atom
		: atom.slice(0, tab)) || "node";
	const token = tab === -1
		? ""
		: atom.slice(tab + 1);

	if (token !== "") {
		try {
			return {
				"label": JSON.parse(token) as string,
				"kind": kind
			};
		} catch { /* fall through to the type */ }
	}

	return { "label": kind, "kind": kind };
}

// A chunk merges the changed nodes that share lines, so `const c = 3;` is one chunk, not six tokens. `edits` is how many
// edit bursts touched its lines, each in-place edit counted.
export interface EditGroup { "label": string; "kind": string; "startLine": number; "endLine": number; "edits": number; "nodeIds": string[] }

// Per 1-based final line, the bursts that touched it. A burst's changed lines map to the final content's by LCS anchors,
// so an edit later replaced in place (`x=1`, then `x=2`, then `x=3`) still counts toward the line it ended on: 3 edits,
// not only the surviving node's one.
function burstAttribution(contents: string[]): Set<number>[] {
	const lineArrays = contents.map((content) => content.split("\n"));
	const finalLines = lineArrays[lineArrays.length - 1];
	const perLine: Set<number>[] = Array.from({ "length": finalLines.length + 1 }, () => new Set<number>());

	for (let step = 1; step < lineArrays.length; step += 1) {
		const prev = lineArrays[step - 1];
		const cur = lineArrays[step];

		// The lines this burst added/changed, in `cur` coords (a deletion attributes to the line it collapsed onto).
		const stepOps = lcsOps(prev, cur);
		const touchedCur = new Set<number>();

		stepOps.forEach(function(op, index) {
			if (op.kind === "ins") {
				touchedCur.add(op.bi);
			} else if (op.kind === "del") {
				const next = stepOps.slice(index).find((later) => later.bi !== undefined);

				touchedCur.add(next?.bi ?? Math.max(0, cur.length - 1));
			}
		});

		// Map `cur` lines to final lines by their surviving matches; anchors bracket the ones that don't survive.
		const curToFinal = new Map<number, number>();
		const matchedCur: number[] = [];

		for (const op of lcsOps(cur, finalLines)) {
			if (op.kind === "eql") {
				curToFinal.set(op.ai, op.bi);
				matchedCur.push(op.ai);
			}
		}

		for (const cursor of touchedCur) {
			const finalLinesHit = new Set<number>();

			if (curToFinal.has(cursor)) {
				finalLinesHit.add(curToFinal.get(cursor) + 1); // survived unchanged → its own final line
			} else {
				// Replaced/deleted later: attribute the final lines that sit between the surrounding surviving anchors.
				let below = -1;
				let above = finalLines.length;

				for (const matched of matchedCur) {
					if (matched < cursor) {
						below = curToFinal.get(matched)!;
					} else {
						above = curToFinal.get(matched)!;
						break;
					}
				}

				if (below + 1 <= above - 1) {
					for (let line = below + 1; line <= above - 1; line += 1) {
						finalLinesHit.add(line + 1);
					}
				} else {
					const anchor = above < finalLines.length
						? above
						: below;

					if (anchor >= 0 && anchor < finalLines.length) {
						finalLinesHit.add(anchor + 1);
					}
				}
			}

			for (const line of finalLinesHit) {
				if (line >= 1 && line <= finalLines.length) {
					perLine[line].add(step);
				}
			}
		}
	}

	return perLine;
}

// Each chunk's `edits` is counted later, in editGroups, once the whole burst chain is there to attribute.
function mergeGroups(nodes: { "id": string; "label": string; "kind": string; "startLine": number; "endLine": number }[]): Omit<EditGroup, "edits">[] {
	const sorted = [...nodes].sort((left, right) => left.startLine - right.startLine || left.endLine - right.endLine);
	const clusters: { "startLine": number; "endLine": number; "members": typeof sorted }[] = [];

	for (const node of sorted) {
		const current = clusters[clusters.length - 1];

		if (current !== undefined && node.startLine <= current.endLine) {
			current.endLine = Math.max(current.endLine, node.endLine);
			current.members.push(node);
		} else {
			clusters.push({
				"startLine": node.startLine,
				"endLine": node.endLine,
				"members": [node]
			});
		}
	}

	// Prefer an Identifier's name as the chunk label; else the longest word-like token; else the cluster's line span.
	const pick = (members: typeof sorted): { "label": string; "kind": string } => {
		const named = members.find((member) => member.kind === "Identifier" && /\w/u.test(member.label));
		const [wordy] = [...members].filter((member) => /^\w[\w$]*$/u.test(member.label)).sort((left, right) => right.label.length - left.label.length);
		const chosen = named ?? wordy;

		return chosen !== undefined
			? { "label": chosen.label, "kind": chosen.kind }
			: { "label": "", "kind": members[0]?.kind ?? "node" };
	};

	return clusters.map(function(cluster) {
		const { label, kind } = pick(cluster.members);

		return {
			"label": label === ""
				? "line " + cluster.startLine
				: label,
			"kind": kind,
			"startLine": cluster.startLine,
			"endLine": cluster.endLine,
			"nodeIds": cluster.members.map((member) => member.id)
		};
	});
}

// The "your edits" chunks. `contents` is the burst chain, HEAD then each burst's result, the last being the working
// content. Its nodes are reidentified forward, so ids hold across bursts, and the chunks are the nodes new or changed
// from HEAD to working, each with a label and the lines the pane highlights on hover. `bursts` is how many bursts made
// the change.
export async function editGroups(contents: string[], options: IdentityOptions = {}): Promise<{ "groups": EditGroup[]; "bursts": number; "cosmetic": boolean[] }> {
	const production = options.production ?? "Program";

	if (contents.length < 2) {
		return { "groups": [], "bursts": 0, "cosmetic": [] };
	}

	try {
		const atomsChain: string[][] = [];
		let lastSpans: Span[] = [];

		for (const content of contents) {
			// BABLR can't parse the empty string (it throws) — an empty file is simply zero nodes. This is the common
			// case for an ADDED file, whose HEAD side is "" (the timeline's base), so it must not abort the whole derive.
			if (content === "") {
				lastSpans = [];
				atomsChain.push([]);
			} else {
				const cst = await (options.parse ?? ((text: string) => cstSpansAsync(text, production, options)))(content);

				lastSpans = cst.spans as Span[];
				atomsChain.push(atomsOf(cst));
			}
		}

		let snapshot = reidentify(null, atomsChain[0]);
		const headIds = new Set(snapshot.nodes.map((node) => node.id));

		for (let index = 1; index < atomsChain.length; index += 1) {
			snapshot = reidentify(snapshot, atomsChain[index]);
		}

		const working = contents[contents.length - 1];
		const workingSpans = lastSpans.filter((span) => !span.trivia);
		const changed: { "id": string; "label": string; "kind": string; "startLine": number; "endLine": number }[] = [];

		snapshot.nodes.forEach(function(node, index) {
			const span = workingSpans[index];

			if (span !== undefined && !headIds.has(node.id)) {
				const { label, kind } = labelFor(node.atom);

				changed.push({
					"id": node.id,
					"label": label,
					"kind": kind,
					"startLine": lineAt(working, span.start),
					"endLine": lineAt(working, span.end)
				});
			}
		});

		// Keep the INNERMOST changed nodes: drop any whose line range strictly contains another changed node's (a
		// container). Otherwise an added file — where every node incl. the root is "new" — collapses into one file-wide
		// blob; dropping containers leaves the real per-statement chunks.
		const minimal = changed.filter((node) => !changed.some((other) => other !== node && other.startLine >= node.startLine && other.endLine <= node.endLine && (other.startLine > node.startLine || other.endLine < node.endLine)));

		// A burst that changed only trivia (whitespace, comments) is cosmetic, as Changes' verdict has it: it isn't counted
		// in a chunk's edits, and the caller folds it.
		const cosmetic = atomsChain.slice(1).map((atoms, index) => atomsEqual(atomsChain[index], atoms));

		// Attribute bursts to final lines, then count the distinct bursts each chunk's line range saw (≥1: it exists).
		const perLine = burstAttribution(contents);
		const groups: EditGroup[] = mergeGroups(minimal).map(function(group) {
			const steps = new Set<number>();

			for (let line = group.startLine; line <= group.endLine; line += 1) {
				for (const step of perLine[line] ?? []) {
					if (cosmetic[step - 1] !== true) {
						steps.add(step);
					}
				}
			}

			return {
				...group,
				"edits": Math.max(1, steps.size)
			};
		});

		return { "groups": groups, "bursts": contents.length - 1, "cosmetic": cosmetic };
	} catch (error) {
		if (error instanceof DOMException && error.name === "AbortError") {
			throw error;
		}

		return { "groups": [], "bursts": contents.length - 1, "cosmetic": [] };
	}
}
