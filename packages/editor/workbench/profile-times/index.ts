import type { CpuProfile } from "@brianjenkins94/editor-api/cpuprofile";
import type { Took } from "../../shared/coverage";
import type { SourceMap } from "./sourcemap";
import { offsetOf } from "./offset-of";
import { originalPosition } from "./sourcemap";

interface Sampled { "line": number; "column": number; "selfMs": number; "totalMs": number; "callers": Record<string, number>; "callees": Record<string, number> }

// A module of the workspace's as a page ran it: its path in the workspace, its source, and its compiled code's map.
export interface ServedModule { "file": string; "source": string; "map": SourceMap }

// Where a function's time went in a profile, at its offsets in its file's source, as lib's TimeReport has it.
export interface ProfiledTime { "start": number; "end": number; "selfMs": number; "totalMs": number; "profiledMs": number; "callers": Record<string, number>; "callees": Record<string, number> }

// (each frame in a module of the workspace's, at its place in the source, by url file://<file>; the rest as they were)
function sourceMapped(profile: CpuProfile, servedAt: (url: string) => ServedModule | undefined): CpuProfile {
	return {
		...profile,
		"nodes": profile.nodes.map(function(node) {
			const module = servedAt(node.callFrame.url);
			const original = module === undefined || node.callFrame.lineNumber < 0
				? undefined
				: originalPosition(module.map, node.callFrame.lineNumber, Math.max(0, node.callFrame.columnNumber));

			return original === undefined
				? node
				: {
						...node,
						"callFrame": {
							...node.callFrame,
							"url": `file://${module.file}`,
							"lineNumber": original.line,
							"columnNumber": original.column
						}
					};
		})
	};
}

function sampled(profile: CpuProfile): Map<string, Map<string, Sampled>> {
	const byId = new Map(profile.nodes.map((node) => [node.id, node]));
	const parentOf = new Map<number, number>();
	const files = new Map<string, Map<string, Sampled>>();

	for (const node of profile.nodes) {
		for (const child of node.children) {
			parentOf.set(child, node.id);
		}
	}

	const nameOf = (id: number | undefined): string | undefined => {
		const name = id === undefined
			? undefined
			: byId.get(id)?.callFrame.functionName;

		return name === undefined || name === "(root)"
			? undefined
			: name || "(anonymous)";
	};

	const shownName = (id: number | undefined): string | undefined => {
		const url = id === undefined
			? undefined
			: byId.get(id)?.callFrame.url;

		return url === "" || url?.startsWith("file://") === true
			? nameOf(id)
			: undefined;
	};

	profile.samples.forEach((leaf, index) => {
		const ms = (profile.timeDeltas[index + 1] ?? profile.timeDeltas[index] ?? 0) / 1000;
		const stack: number[] = [];

		for (let at: number | undefined = leaf; at !== undefined && nameOf(at) !== undefined; at = parentOf.get(at)) {
			stack.push(at);
		}

		const seen = new Set<string>();

		stack.forEach((id, depth) => {
			const { url, lineNumber, columnNumber } = byId.get(id).callFrame;

			if (!url.startsWith("file://")) {
				return;
			}

			const file = url.slice("file://".length);
			const key = `${String(lineNumber)}:${String(columnNumber)}`;
			const functions = files.get(file) ?? new Map<string, Sampled>();
			const known = functions.get(key) ?? {
				"line": lineNumber,
				"column": columnNumber,
				"selfMs": 0,
				"totalMs": 0,
				"callers": {},
				"callees": {}
			};
			const caller = shownName(stack[depth + 1]);
			const callee = depth === 0
				? undefined
				: shownName(stack[depth - 1]);

			files.set(file, functions);
			functions.set(key, known);
			known.selfMs += depth === 0
				? ms
				: 0;

			if (!seen.has(key)) {
				seen.add(key);
				known.totalMs += ms;

				if (caller !== undefined) {
					known.callers[caller] = (known.callers[caller] ?? 0) + ms;
				}

				if (callee !== undefined) {
					known.callees[callee] = (known.callees[callee] ?? 0) + ms;
				}
			}
		});
	});

	return files;
}

// (the innermost function around a place in a file's source)
function functionAround(ts: typeof import("typescript"), parsed: import("typescript").SourceFile, offset: number): import("typescript").Node | undefined {
	let around: import("typescript").Node | undefined;

	parsed.forEachChild(function visit(node) {
		if (node.getStart(parsed) <= offset && offset < node.end) {
			if (ts.isFunctionLike(node)) {
				around = node;
			}

			node.forEachChild(visit);
		}
	});

	return around;
}

// Where a run's time went by its own sampler (shared/sampler.ts), by file: each function's own, of all the run was busy. It
// doesn't know what called what.
export async function tookTimes(took: Took[], sourceOf: (file: string) => string | undefined): Promise<Record<string, ProfiledTime[]>> {
	const { "default": ts } = await import("typescript");
	const busyMs = took.reduce((sum, each) => sum + each.ms, 0);
	const times: Record<string, ProfiledTime[]> = {};

	for (const [file, its] of Map.groupBy(took, (each) => each.file)) {
		const source = sourceOf(file);

		if (source === undefined) {
			continue;
		}

		const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
		const byStart = new Map<number, ProfiledTime>();

		for (const { line, character, ms } of its) {
			const around = functionAround(ts, parsed, offsetOf(source, line, character));

			if (around !== undefined) {
				const start = around.getStart(parsed);
				const selfMs = (byStart.get(start)?.selfMs ?? 0) + ms;

				byStart.set(start, {
					"start": start,
					"end": around.end,
					"selfMs": selfMs,
					"totalMs": selfMs,
					"profiledMs": busyMs,
					"callers": {},
					"callees": {}
				});
			}
		}

		if (byStart.size > 0) {
			times[file] = [
				...byStart.values()
			];
		}
	}

	return times;
}

// The functions of the workspace's that a profile sampled, by file: each function the innermost one around where the
// profile placed it, with its time, at its offsets.
export async function profileTimes(profile: CpuProfile, servedAt: (url: string) => ServedModule | undefined): Promise<Record<string, ProfiledTime[]>> {
	const { "default": ts } = await import("typescript");
	const sources = new Map(profile.nodes.map((node) => servedAt(node.callFrame.url)).filter((module) => module !== undefined).map((module) => [module.file, module.source]));
	const profiledMs = (profile.endTime - profile.startTime) / 1000;
	const times: Record<string, ProfiledTime[]> = {};

	for (const [file, functions] of sampled(sourceMapped(profile, servedAt))) {
		const source = sources.get(file) ?? "";
		const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
		const byStart = new Map<number, ProfiledTime>();

		for (const each of functions.values()) {
			const around = functionAround(ts, parsed, offsetOf(source, each.line, Math.max(0, each.column)));

			if (around !== undefined) {
				const start = around.getStart(parsed);
				const known = byStart.get(start);

				byStart.set(start, known === undefined
					? {
							"start": start,
							"end": around.end,
							"selfMs": each.selfMs,
							"totalMs": each.totalMs,
							"profiledMs": profiledMs,
							"callers": each.callers,
							"callees": each.callees
						}
					: {
							...known,
							"selfMs": known.selfMs + each.selfMs,
							"totalMs": known.totalMs + each.totalMs,
							"callers": {
								...known.callers,
								...each.callers
							},
							"callees": {
								...known.callees,
								...each.callees
							}
						});
			}
		}

		if (byStart.size > 0) {
			times[file] = [
				...byStart.values()
			];
		}
	}

	return times;
}
