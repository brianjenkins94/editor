// SOURCE: https://claude.ai/artifact/FgzPgrAL8H4NwmqmPdHyTc
import { isEntry } from "@brianjenkins94/util/env";

type Role = "ask" | "code" | "detail" | "filler" | "heading" | "narration" | "repeat" | "result" | "risk" | "you";

export interface Sentence {
	"ref": string;
	"text": string;
	"role": Role;
	"tier": "dimmed" | "highlighted" | "plain";
	"reason": string;
	"words": number;
}

export interface Block {
	"kind": "code" | "heading" | "item" | "label" | "paragraph";
	"level": number;
	"marker": string;
	"sentences": Sentence[];
}

export interface Marked {
	"blocks": Block[];
	"question": string;
	"fingerprint": string;
}

export interface MarkOptions {
	// What the on-topic lines are matched against; the reply's own questions when it's empty.
	"question"?: string;
	// How much of a sentence an earlier one has to have said for it to be a repeat, from 0 to 1.
	"overlap"?: number;
	// The most lines marked as on-topic.
	"lines"?: number;
}

const STOP = new Set("a an and are as at be been being but by can could did do does done for from had has have he her his how i if in into is it its me my no not of on or our out she so than that the their them then there these they this those to too up us was we were what when where which while who why will with would you your i'm i've i'll i'd we're it's that's there's two one three own all any each also just only some such very more most other same both".split(" "));
const SUFFIXES = [
	"ation",
	"ment",
	"ness",
	"ing",
	"ed",
	"ly",
	"er"
];

const RISK = /\b(?:not (?:yet )?(?:checked|tested|verified|covered|run|pushed)|nothing (?:has been|is|was) (?:checked|tested|verified)|untested|unverified|unchecked|hasn'?t (?:run|been (?:run|tested|checked))|haven'?t (?:run|tested|checked)|never (?:run|ran|tested)|won'?t run|doesn'?t run|skips?|skipped|first real run|irreversible|can(?:no|')?t be undone|destructive|data loss|breaking change|every (?:consumer|user|install)|is the release|isn'?t (?:in|included)|not included|(?:roughly |about )?doubles?|at risk|risky|caution|warning)\b/iu;
const WEAK_RISK = /\b(?:fails?|failed|failing|errors?|broke|breaks|regress\w*|conflicts?)\b/iu;
const CONDITION = /^(?:if|when|unless|any|each|whether)\b/iu;
const YOU = /\byour?\b[^.]+\b(need|should|must|have to|decide|confirm|approve|review|before|uncommitted|want)\b/iu;
const FILLER = /^(?:(?:great|good) question|sure|certainly|absolutely|of course|in summary|to summari[sz]e|to recap|overall|in short|in conclusion|let me know|hope this helps|feel free|happy to)\b/iu;
const NARRATION = /^(?:now|next|then|first|okay|ok|alright|let me|i'?ll|i will|i'?m going to)\b|\bi'?m (?:now )?(?:writing|moving|adding|updating|running|checking|looking|starting|cleaning|working|fixing|building|creating|going|testing|reading)\b|^here(?:'s| is) (?:what|how)\b/iu;
const RESULT = /\b(?:i'?ve (?:built|added|made|written|fixed|created|committed|updated|moved)|nothing is pushed|pass(?:es|ed)?|landed|committed|merged|deployed|report nothing|no behaviou?r change)\b/iu;

function stemOf(word: string) {
	let stem = word.replace(/['’]s$/u, "");

	if (stem.length <= 3 || /(?:ss|us|is)$/u.test(stem)) {
		return stem;
	}

	if (stem.endsWith("ies")) {
		return stem.slice(0, -3) + "y";
	}

	stem = stem.replace(/s$/u, "");

	const suffix = SUFFIXES.find((candidate) => stem.endsWith(candidate) && stem.length - candidate.length >= 3);

	if (suffix !== undefined) {
		stem = stem.slice(0, -suffix.length);
	}

	return /(.)\1$/u.test(stem) && !/(?:ll|ss)$/u.test(stem)
		? stem.slice(0, -1)
		: stem;
}

function wordsOf(text: string): string[] {
	return text.toLowerCase().match(/[a-z0-9](?:[a-z0-9'’_.-]*[a-z0-9])?/gu) ?? [];
}

function stemsOf(text: string) {
	return new Set(wordsOf(text.replaceAll(/[`*]/gu, "")).filter((word) => word.length > 1 && !STOP.has(word) && !/^\d+$/u.test(word)).map(stemOf));
}

// What's read as prose: no code, no bold, and a link as its text.
function proseOf(text: string) {
	return text.replaceAll(/`[^`]*`/gu, " ").replaceAll("**", "").replaceAll(/\[([^\]]*)\]\([^)]*\)/gu, "$1").trim();
}

interface Parsed { "kind": Block["kind"]; "level": number; "marker": string; "text": string }

function blocksOf(source: string) {
	const blocks: Parsed[] = [];
	let paragraph: Parsed | undefined;
	let code: string[] | undefined;

	function add(kind: Block["kind"], text: string, level = 0, marker = "") {
		const block = {
			"kind": kind,
			"level": level,
			"marker": marker,
			"text": text
		};

		blocks.push(block);
		paragraph = undefined;

		return block;
	}

	for (const line of source.replaceAll("\r", "").split("\n")) {
		if (/^\s*```/u.test(line)) {
			if (code === undefined) {
				code = [];
			} else {
				add("code", code.join("\n"));
				code = undefined;
			}
		} else if (code !== undefined) {
			code.push(line);
		} else if (line.trim() === "") {
			paragraph = undefined;
		} else {
			const item = /^(\s*)([*+-]|\d+[.)])\s+(.*)$/u.exec(line);
			const heading = /^#{1,6}\s+(.*)$/u.exec(line);
			const last = blocks.at(-1);

			if (item !== null) {
				add("item", item[3], Math.min(3, Math.floor(item[1].replaceAll("\t", "  ").length / 2)), /\d/u.test(item[2])
					? item[2]
					: "•");
			} else if (heading !== null) {
				add("heading", heading[1]);
			} else if (line.startsWith("|")) {
				add("paragraph", line.trim());
			} else if (paragraph === undefined && line.trim().endsWith(":") && wordsOf(line).length <= 14) {
				add("label", line.trim());
			} else if (paragraph === undefined && /^\s/u.test(line) && last?.kind === "item") {
				last.text += " " + line.trim();
			} else if (paragraph === undefined) {
				paragraph = add("paragraph", line.trim());
			} else {
				paragraph.text += " " + line.trim();
			}
		}
	}

	if (code !== undefined) {
		add("code", code.join("\n"));
	}

	return blocks;
}

// Code and abbreviations hold full stops that end nothing, so they're stood in for while the text is split.
function sentencesOf(text: string) {
	const codes: string[] = [];
	const held = text.replaceAll(/`[^`]*`/gu, function(code) {
		codes.push(code);

		return "" + (codes.length - 1) + "";
	}).replaceAll(/\b(?:e\.g|i\.e|etc|vs|approx|mr|mrs|dr|st)\./giu, (abbreviation) => abbreviation.replaceAll(".", ""));

	return held.split(/(?<=[.!?…]["'”’)\]*_]*)\s+(?=[\p{Lu}\d"'“‘([*_])/u).map((sentence) => sentence.replaceAll("", ".").replaceAll(/(\d+)/gu, (_, index) => codes[Number(index)]).trim()).filter((sentence) => sentence !== "");
}

function roleOf(text: string, kind: Block["kind"]): { "role": Role; "reason": string } {
	const prose = proseOf(text);

	if (kind === "code") {
		return { "role": "code", "reason": "" };
	}

	if (kind !== "heading" && /\?\s*["'”’)*_]*$/u.test(prose)) {
		return { "role": "ask", "reason": "ask" };
	}

	const risk = RISK.exec(prose) ?? (CONDITION.test(prose)
		? null
		: WEAK_RISK.exec(prose));

	if (risk !== null) {
		return { "role": "risk", "reason": "risk · " + risk[0].toLowerCase() };
	}

	if (kind === "heading" || kind === "label") {
		return { "role": "heading", "reason": "" };
	}

	const you = YOU.exec(prose);

	if (you !== null) {
		return { "role": "you", "reason": "for you · " + you[1].toLowerCase() };
	}

	if (FILLER.test(prose)) {
		return { "role": "filler", "reason": "filler" };
	}

	if (NARRATION.test(prose)) {
		return { "role": "narration", "reason": "narration" };
	}

	return {
		"role": RESULT.test(prose)
			? "result"
			: "detail",
		"reason": ""
	};
}

function fingerprintOf(sentences: Sentence[]) {
	let hash = 0x811C9DC5;

	for (const character of sentences.map((sentence) => sentence.tier + sentence.role).join("|")) {
		hash = Math.imul(hash ^ character.codePointAt(0), 0x01000193) >>> 0;
	}

	return hash.toString(16).padStart(8, "0");
}

export function mark(source: string, { question = "", overlap = 0.7, lines = 2 }: MarkOptions = {}): Marked {
	const sentences: Sentence[] = [];
	const stems = new Map<Sentence, Set<string>>();
	const blocks = blocksOf(source).map(function({ text, ...block }): Block {
		return {
			...block,
			"sentences": (block.kind === "item" || block.kind === "paragraph"
				? sentencesOf(text)
				: [text]).map(function(part) {
				const sentence: Sentence = {
					"ref": "S" + (sentences.length + 1),
					"text": part,
					"tier": "plain",
					"words": wordsOf(block.kind === "code"
						? part
						: proseOf(part)).length,
					...roleOf(part, block.kind)
				};

				sentences.push(sentence);
				stems.set(sentence, stemsOf(part));

				return sentence;
			})
		};
	});

	const unremarkable = (sentence: Sentence) => sentence.role === "detail" || sentence.role === "result";

	sentences.forEach(function(sentence, index) {
		const own = stems.get(sentence);

		if (!unremarkable(sentence) || own.size < 5) {
			return;
		}

		let most = 0;
		let repeated = "";

		for (const earlier of sentences.slice(0, index)) {
			const theirs = stems.get(earlier);

			if (earlier.role !== "heading" && earlier.role !== "code" && theirs.size >= 3) {
				const shared = own.intersection(theirs).size / Math.min(own.size, theirs.size);

				if (shared > most) {
					most = shared;
					repeated = earlier.ref;
				}
			}
		}

		if (most >= overlap) {
			sentence.role = "repeat";
			sentence.reason = "repeats " + repeated;
		}
	});

	// On-topic: the few sentences that share the most rare words with the question.
	const asked = question.trim() === ""
		? sentences.filter((sentence) => sentence.role === "ask").map((sentence) => proseOf(sentence.text)).join(" ")
		: question.trim();
	const wanted = stemsOf(asked);
	const rarity = (stem: string) => Math.log((sentences.length + 1) / (sentences.filter((sentence) => stems.get(sentence).has(stem)).length + 0.5));
	const topical = sentences.filter(unremarkable).map(function(sentence) {
		const hits = [...wanted].filter((stem) => stems.get(sentence).has(stem));

		return {
			"sentence": sentence,
			"hits": hits,
			"score": hits.reduce((sum, stem) => sum + rarity(stem), 0)
		};
	}).filter(({ score }) => score > 0.5).toSorted((one, other) => other.score - one.score).slice(0, lines);

	for (const { sentence, hits } of topical) {
		sentence.tier = "highlighted";
		sentence.reason = "on-topic · " + hits.join(", ");
	}

	for (const sentence of sentences) {
		if (sentence.role === "ask" || sentence.role === "risk" || sentence.role === "you") {
			sentence.tier = "highlighted";
		} else if (sentence.role === "filler" || sentence.role === "narration" || sentence.role === "repeat") {
			sentence.tier = "dimmed";
		}
	}

	return {
		"blocks": blocks,
		"question": asked,
		"fingerprint": fingerprintOf(sentences)
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const reply = [
		"Now I'm wiring `pages.ts` into the publish script.",
		"",
		"The explorer's page is published from lib on every release. Now the CI path hasn't run anywhere.",
		"",
		"- Every release of lib has the explorer's page published. It took 7 s, e.g. on this Mac.",
		"- You should review `server.ts` first.",
		"",
		"```bash",
		"git push? # not tested",
		"```",
		"",
		"Should I push the two commits?"
	].join("\n");
	const marked = mark(reply);
	const tiers = Object.fromEntries(marked.blocks.flatMap((block) => block.sentences).map((sentence) => [
		sentence.text,
		[sentence.tier, sentence.reason]
	]));

	assert.deepEqual(tiers, {
		"Now I'm wiring `pages.ts` into the publish script.": ["dimmed", "narration"],
		"The explorer's page is published from lib on every release.": ["plain", ""],
		// A risk is never dimmed, though it starts as narration does.
		"Now the CI path hasn't run anywhere.": ["highlighted", "risk · hasn't run"],
		"Every release of lib has the explorer's page published.": ["dimmed", "repeats S2"],
		"It took 7 s, e.g. on this Mac.": ["plain", ""],
		"You should review `server.ts` first.": ["highlighted", "for you · review"],
		"git push? # not tested": ["plain", ""],
		"Should I push the two commits?": ["highlighted", "ask"]
	});

	// The same text always gets the same marks, and the fingerprint moves only when a mark does.
	assert.equal(mark(reply).fingerprint, marked.fingerprint);
	assert.notEqual(mark(reply, { "question": "How long did it take on this Mac?" }).fingerprint, marked.fingerprint);
}
