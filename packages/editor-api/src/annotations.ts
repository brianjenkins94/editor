/**
 * Span annotations: placing something on code so it stays on that code through edits, reformatting, a branch switch and
 * a move to another file (RUNTIME-EVIDENCE.md's *Durable annotations on spans*, in brianjenkins94/editor). The editor's BABLR does the work — one worker,
 * its parses cached by content — and an extension reaches it through three commands the bridge registers, which these
 * call:
 *
 * - `spans(source)`: the spans of a text an annotation can attach to — each one's id (a content-addressed hash, so it
 *   survives edits around it and moves with its code), type and offsets; punctuation and comments left out.
 * - `refer(source, file, ranges)`: a reference to the span standing for each `[start, end)` range of `source` — what an
 *   annotation keeps (silo's `SpanRef`: the span's id, its shape and neighbours, the commit it was made against).
 *   `undefined` for a range no span stands for.
 * - `resolve(source, file, refs, options)`: where each reference's span is in `source` now, in the order given.
 *
 * Each answers an `Answer`, one of three — tell them apart, because they mean different things to an annotation:
 *
 * - `{ value }`: the answer;
 * - `{ unparsable }`: BABLR's grammar doesn't take the text as it is (why) — often a file mid-edit. Nothing can be
 *   placed or found in it, but nothing is lost either: keep what's placed where it last was, and look again when the
 *   text changes. (The editor already says so, on the file, in the Problems view.)
 * - `{ unavailable }`: there's no editor BABLR to ask (why): no bridge, as on a desktop build today, or it failed.
 *
 * Batch them: one call for every range or reference in a text, not one each — each call is a round trip to the worker.
 *
 * What `resolve` answers for each reference (silo's `Resolution`), by `status`:
 *
 * - `attached`: on its own span, at `candidate`;
 * - `moved`: on its own span in another file (`candidate.file`) — the code was moved there;
 * - `re-placed`: its span is gone (edited), and the best match was sure enough to take: `candidate`, with `ref` the
 *   reference as it would be made there now — store it, so the next resolve finds it by its id;
 * - `uncertain`: the best match, `candidate`, is weak, or too close to a second (`alternatives`) — show it there, marked,
 *   and let the person confirm or re-place it;
 * - `orphaned`: lost — its code is gone. Nothing is placed; keep the annotation (its code may come back on another branch)
 *   and let the person re-place or dismiss it.
 *
 * A lost reference is looked for further before it's orphaned: in the other files that differ from the last commit, and
 * followed from the commit it was made against. `options.texts` adds texts the file went through that the caller knows
 * (an edit history), each followed the same way. `options.observed` is for references to what ran (runtime evidence):
 * found by their id alone — one that's lost fades rather than being looked for. `options.types` — by span id, its
 * TypeScript type and the types seen at run time — lets a match prefer spans of the same type.
 */

import type { ChangeVerdict } from "./git";
import type { Resolution, SpanRef } from "./spans";
import { isEntry } from "@brianjenkins94/util/env";

export type { Resolution, SpanRef, Status } from "./spans";

/** A span of a text an annotation can attach to: its id, what BABLR's grammar calls it (`FunctionDeclaration`, `Identifier`),
 *  and its `[start, end)` offsets. One code can have several, each a name for it. */
export interface Span { "id": string; "type": string; "start": number; "end": number }

/** Where a reference's span is now, and — when it was found other than by its id — the reference as made there now. */
export type Resolved = Resolution & { "ref"?: SpanRef };

/** How `resolve` looks (see above). */
export interface ResolveOptions { "observed"?: boolean; "types"?: Record<string, { "inferred"?: string; "observed"?: string[] }>; "texts"?: string[] }

/** What a call answers (see above): the answer, or why there's none — the text can't be parsed, or there's no BABLR. */
export type Answer<T> = { "value": T } | { "unparsable": string } | { "unavailable": string };

/** What runs the commands: an extension's `vscode.commands`. */
export interface Commands { "executeCommand": <T>(command: string, ...rest: unknown[]) => PromiseLike<T> }

/** The editor's span annotations, through `commands` (an extension's `vscode.commands`). The bridge's commands answer
 *  `{ value }` or `{ unparsable }`; a command that's missing, fails or answers anything else is `{ unavailable }`. */
export function annotations(commands: Commands) {
	const run = async <T>(command: string, ...rest: unknown[]): Promise<Answer<T>> => {
		try {
			const answer = await commands.executeCommand<unknown>(command, ...rest);

			if (answer !== null && typeof answer === "object" && ("value" in answer || (("unparsable" in answer) && typeof answer.unparsable === "string"))) {
				return answer as Answer<T>;
			}

			return { "unavailable": `${command} answered nothing usable` };
		} catch (error) {
			return {
				"unavailable": error instanceof Error
					? error.message
					: `${command} failed`
			};
		}
	};

	return {
		"spans": async (source: string): Promise<Answer<Span[]>> => (source === ""
			? { "value": [] }
			: run<Span[]>("editor.annotations.spans", source)),
		"refer": async (source: string, file: string, ranges: { "start": number; "end": number }[]): Promise<Answer<(SpanRef | undefined)[]>> => (ranges.length === 0
			? { "value": [] }
			: run<(SpanRef | undefined)[]>("editor.annotations.refer", source, file, ranges)),
		"resolve": async (source: string, file: string, refs: SpanRef[], options: ResolveOptions = {}): Promise<Answer<Resolved[]>> => (refs.length === 0
			? { "value": [] }
			: run<Resolved[]>("editor.annotations.resolve", source, file, refs, options)),
		// What a change from `before` to `after` is: cosmetic or semantic, and where (BABLR's identity analysis).
		"classify": async (before: string, after: string): Promise<Answer<ChangeVerdict>> => run<ChangeVerdict>("editor.annotations.classify", before, after)
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;

	// Commands that answer each command with its function of the arguments: one not there is thrown at.
	function commands(answers: Map<string, (...rest: unknown[]) => unknown>): Commands {
		return {
			"executeCommand": async function<T>(command: string, ...rest: unknown[]): Promise<T> {
				if (!answers.has(command)) {
					throw new Error(`command '${command}' not found`);
				}

				return Promise.resolve(answers.get(command)(...rest) as T);
			}
		};
	}

	const reference = (span: string, file: string) => ({ "span": span, "file": file }) as SpanRef;

	// the answer, as the bridge gives it
	{
		const ref = reference("a1", "a.ts");
		const editor = annotations(commands(new Map<string, (...rest: unknown[]) => unknown>([
			[
				"editor.annotations.spans",
				() => ({
					"value": [
						{ "id": "a1", "start": 0, "end": 1 }
					]
				})
			],
			[
				"editor.annotations.refer",
				(...rest) => ({
					"value": (rest[2] as unknown[]).map((_, index) => (index === 0
						? ref
						: undefined))
				})
			],
			[
				"editor.annotations.resolve",
				() => ({
					"value": [
						{ "status": "attached", "alternatives": [] }
					]
				})
			]
		])));

		assert.deepEqual(await editor.spans("a"), {
			"value": [
				{ "id": "a1", "start": 0, "end": 1 }
			]
		});
		assert.deepEqual(await editor.refer("a", "a.ts", [
			{ "start": 0, "end": 1 },
			{ "start": 1, "end": 1 }
		]), {
			"value": [ref, undefined]
		}, "a range no span stands for is undefined in the answer");
		assert.deepEqual(await editor.resolve("a", "a.ts", [ref]), {
			"value": [
				{ "status": "attached", "alternatives": [] }
			]
		});
	}

	// a text BABLR can't parse: why, not a lost annotation
	{
		const editor = annotations(commands(new Map<string, (...rest: unknown[]) => unknown>([
			[
				"editor.annotations.refer",
				() => ({ "unparsable": "rejected root state" })
			],
			[
				"editor.annotations.resolve",
				() => ({ "unparsable": "rejected root state" })
			]
		])));

		assert.deepEqual(await editor.refer("do x++", "a.js", [
			{ "start": 0, "end": 1 }
		]), { "unparsable": "rejected root state" });
		assert.deepEqual(await editor.resolve("do x++", "a.js", [
			reference("a1", "a.js")
		]), { "unparsable": "rejected root state" });
	}

	// no editor BABLR: unavailable, and why
	{
		const none = await annotations(commands(new Map())).refer("a", "a.ts", [
			{ "start": 0, "end": 1 }
		]);
		const odd = await annotations(commands(new Map<string, (...rest: unknown[]) => unknown>([
			[
				"editor.annotations.spans",
				() => [1, 2]
			]
		]))).spans("a");

		assert.match("unavailable" in none
			? none.unavailable
			: "", /not found/u);
		assert.ok("unavailable" in odd, "an answer of another shape (an older bridge's bare array) isn't taken as one");
	}
}
