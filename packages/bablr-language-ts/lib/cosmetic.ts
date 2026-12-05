// A change is cosmetic when it touches only trivia (whitespace, line breaks, indentation, comments), and semantic
// otherwise. It's decided by structure, not by diffing text: both versions are parsed with `cstSpans`, and the whole
// parse's Merkle hash is compared. Trivia never enters a hash, so equal hashes mean only trivia moved.
import type { ChangeKind } from "./identity";
import { cstSpans, cstSpansAsync } from "./spans";

// "unparsable" when a side can't be parsed (a grammar gap, or invalid source): the caller falls back to a text diff
// rather than trust a structural verdict.
export function classifyChange(before, after, production = "Program"): ChangeKind {
	if (before === after) {
		return "cosmetic";
	}

	let beforeHash;
	let afterHash;

	try {
		beforeHash = cstSpans(before, production).hash;
		afterHash = cstSpans(after, production).hash;
	} catch {
		return "unparsable";
	}

	return beforeHash === afterHash
		? "cosmetic"
		: "semantic";
}

// classifyChange, paced so a slow parse doesn't hold the thread, and cancelled through `options.signal`. On abort the
// promise rejects with an AbortError, which isn't "unparsable": that's still a verdict the caller should trust.
export async function classifyChangeAsync(before, after, production = "Program", options: { "signal"?: AbortSignal; "budget"?: number } = {}): Promise<ChangeKind> {
	if (before === after) {
		return "cosmetic";
	}

	let beforeHash;
	let afterHash;

	try {
		beforeHash = (await cstSpansAsync(before, production, options)).hash;
		afterHash = (await cstSpansAsync(after, production, options)).hash;
	} catch (error) {
		if (error instanceof DOMException && error.name === "AbortError") {
			throw error; // cancellation is not a verdict — let the caller drop it
		}

		return "unparsable";
	}

	return beforeHash === afterHash
		? "cosmetic"
		: "semantic";
}
