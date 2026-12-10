// SOURCE: https://claude.ai/artifact/FgzPgrAL8H4NwmqmPdHyTc
import type { Node } from "./markdown";
import { isEntry } from "@brianjenkins94/util/env";
import nlp from "compromise/two";
import { stem } from "porter2";
import { CHECKING_VERBS, NEGATION, PROBLEM_NOUNS, PROBLEM_VERBS } from "./lexicon";
import { markdownOf, parse, sliceOf, textOf } from "./markdown";

type Role = "ask" | "code" | "detail" | "filler" | "heading" | "note" | "repeat" | "result" | "risk" | "you";

// What the agent wrote at once. It's a progress note when a tool call followed, as the transcript says.
export interface Message {
	"text": string;
	"note": boolean;
}

type Kind = "cell" | "code" | "heading" | "label" | "prose";

export interface Sentence {
	"ref": string;
	// Its Markdown.
	"text": string;
	"role": Role;
	"tier": "dimmed" | "highlighted" | "plain";
	"reason": string;
	"words": number;
}

export interface Marked {
	// The reply as it was parsed, where each paragraph, heading, table cell and code block holds its sentences.
	"tree": Node;
	"sentences": Sentence[];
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

// The small words that say nothing of what a sentence is about: compromise's, by how it tags them, and a few it tags as
// something else.
// SOURCE: https://github.com/spencermountain/compromise/issues/985
const SMALL_TAGS = /^(?:Adverb|Auxiliary|Conjunction|Copula|Determiner|Modal|Negative|Possessive|Preposition|Pronoun|QuestionWord)$/u;
const { lexicon } = (nlp.model() as { "one": { "lexicon": Record<string, string[] | string> } }).one;
const SMALL = new Set([
	...Object.keys(lexicon).filter((word) => [lexicon[word]].flat().some((tag) => SMALL_TAGS.test(tag))),
	..."be been being do does did done have has had one two three no own same all other most here there also just".split(" ")
]);

// A contraction is small when what it's short for is: "isn't" is "is" and "not".
function isSmall(word: string) {
	return SMALL.has(word) || (word.includes("'") && nlp(word).json()[0].terms.every((term) => SMALL.has(term.implicit || term.normal)));
}

function formsOf(word: string) {
	const root = word.replace(/e$/u, "");

	return /[^aeiou]y$/u.test(word)
		? [
				word,
				word + "ing",
				word.slice(0, -1) + "ies",
				word.slice(0, -1) + "ied"
			]
		: [
				word,
				word + "s",
				word + "es",
				root + "ed",
				root + "ing"
			];
}

// A problem or a warning is a risk unless it's negated ("no errors"). A check or a step is one when it is ("hasn't run").
const CUE = new RegExp("\\b(?:" + [
	"(?<warning>untested|unverified|unimplemented|unconfirmed|irreversible|destructive|data loss|breaking change|every (?:consumer|user|install)|is the release|first real run|(?:roughly |about )?doubles?|at risk|risky|caution|(?:was|were) skipped|unpushed|unresolved|(?:is|are|still) uncommitted)",
	"(?<problem>broke|regress\\w*|" + [
		...PROBLEM_VERBS,
		...PROBLEM_NOUNS
	].flatMap(formsOf).join("|") + ")",
	"(?<step>run|ran|push|pushed|committed|installed|deployed|merged|built|covered|included|undone|tried|looked|started|finished|connected|reached|" + CHECKING_VERBS.flatMap(formsOf).join("|") + ")"
].join("|") + ")\\b", "giu");
const NEGATED = new RegExp("\\b(?:(?:" + NEGATION.join("|") + "|without)\\b(?! only\\b)|\\w+n't\\b)(?:\\s+[\\w'-]+){0,3}\\s+$", "iu");
// A step that isn't needed is no risk for not being done ("no need to run it").
const UNNEEDED = /^(?:needn't|\S+\s+(?:need|have to))\b/iu;
const CONDITION = /^(?:if|when|unless|any|each|whether)\b/iu;
// What's for the person is an instruction, or says that only they can do it.
const YOU = /^(?:(?:please|then),? )?(?:(?:restart|reload|paste|put|close|choose|sign in)\b(?!:)|run (?:it|this|that|these)\b)|\b(?:tell me (?:if|when|which|once)|(?:logged|signed) in, tell me|you(?:'ll)? (?:need|have) to|you (?:should|must|may want to)|yourself|(?:until|unless) you (?:say|tell|approve|confirm|decide))\b/iu;
// Or it's an instruction after what it depends on: "Once it's restarted, reload the page."
const OPENING = /^(?:(?:if|once|when|to|before|after|until|unless|for|separately|otherwise)\b[^,:;]*,(?: then)?(?: please)?|please)\s+/iu;
const FILLER = /^(?:(?:great|good) question|sure|certainly|absolutely|of course|in summary|to summari[sz]e|to recap|overall|in short|in conclusion|let me know|hope this helps|feel free|happy to)\b/iu;
const RESULT = /\b(?:i'?ve (?:built|added|made|written|fixed|created|committed|updated|moved)|nothing is pushed|pass(?:es|ed)?|landed|committed|merged|deployed|report nothing|no behaviou?r change)\b/iu;

function wordsOf(text: string): string[] {
	return text.toLowerCase().replaceAll("’", "'").match(/[a-z0-9](?:[a-z0-9'_.-]*[a-z0-9])?/gu) ?? [];
}

// Each stem, with the word it was first met as.
function stemsOf(text: string) {
	const stems = new Map<string, string>();

	for (const word of wordsOf(text)) {
		if (word.length > 1 && !isSmall(word) && !/^\d+$/u.test(word) && !stems.has(stem(word))) {
			stems.set(stem(word), word);
		}
	}

	return stems;
}

// Where a text's sentences are. They're looked for in a copy as long as the text. In it, code is blanked, as its full
// stops end nothing, and so is a number's unit, as "7 s." would be read as an abbreviation. A full stop inside closing
// marks is moved past them, as it would be missed.
function rangesOf(nodes: Node[]) {
	const blank = (held: string) => "\uE000".repeat(held.length);
	const copy = textOf(nodes, blank)
		.replaceAll("\n", " ")
		.replaceAll(/(?<=\d\s?)[a-z]+(?=\.\s)/giu, blank)
		.replaceAll(/([.!?…])(["'”’)\]]+(?=\s+\P{Ll}))/gu, "$2$1");

	return nlp.tokenize(copy).json({ "offset": true }).map(({ "offset": { start, length } }) => [start, start + length]);
}

function kindOf(node: Node, [parent, grandparent]: Node[]): Kind {
	const text = textOf([node]);

	if (node.type === "heading" || (node.type === "tableCell" && grandparent.children[0] === parent)) {
		return "heading";
	}

	if (node.type === "tableCell") {
		return "cell";
	}

	return parent.type !== "listItem" && text.endsWith(":") && wordsOf(text).length <= 14
		? "label"
		: "prose";
}

function riskOf(prose: string) {
	for (const { "0": cue, groups, index } of prose.matchAll(CUE)) {
		const negated = NEGATED.exec(prose.slice(0, index));

		if (groups["step"] !== undefined && negated !== null && !UNNEEDED.test(negated[0])) {
			return (negated[0] + cue).toLowerCase();
		}

		if (groups["step"] === undefined && negated === null && (groups["problem"] === undefined || !CONDITION.test(prose))) {
			return cue.toLowerCase();
		}
	}

	return undefined;
}

// The word after the opening is looked up alone, as a name after it ("restart debug-mcp") has it read as a noun.
function instructionOf(prose: string) {
	const opening = OPENING.exec(prose);
	const [first] = opening === null
		? []
		: wordsOf(prose.slice(opening[0].length));

	return first !== undefined && nlp(first).has("#Infinitive")
		? first
		: "";
}

function roleOf(prose: string, kind: Kind): { "role": Role; "reason": string } {
	if (kind === "code") {
		return { "role": "code", "reason": "" };
	}

	// (a question in a table is one it's about, not one for you)
	if (kind !== "cell" && kind !== "heading" && /\?\s*["'”’)*_]*$/u.test(prose)) {
		return { "role": "ask", "reason": "ask" };
	}

	const risk = riskOf(prose);

	if (risk !== undefined) {
		return { "role": "risk", "reason": "risk · " + risk };
	}

	if (kind === "heading" || kind === "label") {
		return { "role": "heading", "reason": "" };
	}

	const you = YOU.exec(prose)?.[0] ?? instructionOf(prose);

	if (you !== "") {
		return { "role": "you", "reason": "for you · " + you.toLowerCase() };
	}

	if (FILLER.test(prose)) {
		return { "role": "filler", "reason": "filler" };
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

const unremarkable = (sentence: Sentence) => sentence.role === "detail" || sentence.role === "result";

export function mark(source: Message[] | string, { question = "", overlap = 0.7, lines = 2 }: MarkOptions = {}): Marked {
	const sentences: Sentence[] = [];
	const stems = new Map<Sentence, Map<string, string>>();
	const notes = new Set<Sentence>();
	const messages = typeof source === "string"
		? [
				{ "text": source, "note": false }
			]
		: source;

	function sentenceOf(children: Node[], kind: Kind, note: boolean): Node {
		// (code it starts with leaves a space, so the word after it isn't read as the first)
		const prose = textOf(children, () => " ").replaceAll("’", "'").trimEnd();
		const sentence: Sentence = {
			"ref": "S" + (sentences.length + 1),
			"text": markdownOf(children),
			"tier": "plain",
			"words": wordsOf(prose).length,
			...roleOf(prose, kind)
		};

		if (note) {
			notes.add(sentence);

			if (unremarkable(sentence) || sentence.role === "heading") {
				sentence.role = "note";
			}
		}

		sentences.push(sentence);
		stems.set(sentence, stemsOf(textOf(children)));

		return { "type": "sentence", "ref": sentence.ref, "children": children };
	}

	function withSentences(node: Node, above: Node[], note: boolean): Node {
		if (node.type === "code") {
			return {
				"type": "code",
				"children": [
					sentenceOf([
						{ "type": "text", "value": node.value }
					], "code", note)
				]
			};
		}

		if (node.type === "heading" || node.type === "paragraph" || node.type === "tableCell") {
			const kind = kindOf(node, above);
			const ranges = kind === "cell" || kind === "prose"
				? rangesOf(node.children)
				: [
						[0, textOf(node.children).length]
					];

			return {
				...node,
				"children": ranges.map(([from, to]) => sentenceOf(sliceOf(node.children, from, to), kind, note))
			};
		}

		return node.children === undefined
			? node
			: {
					...node,
					"children": node.children.map((child) => withSentences(child, [node, ...above], note))
				};
	}

	const tree = {
		"type": "root",
		"children": messages.flatMap((message) => withSentences(parse(message.text), [], message.note).children)
	};

	sentences.forEach(function(sentence, index) {
		const own = stems.get(sentence);

		if (!unremarkable(sentence) || own.size < 5) {
			return;
		}

		let most = 0;
		let repeated = "";

		for (const earlier of sentences.slice(0, index)) {
			const theirs = stems.get(earlier);

			// (an answer says again what its progress notes did, and it's the one to read)
			if (!notes.has(earlier) && earlier.role !== "heading" && earlier.role !== "code" && theirs.size >= 3) {
				const shared = [
					...own.keys()
				].filter((key) => theirs.has(key)).length / Math.min(own.size, theirs.size);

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
		? sentences.filter((sentence) => sentence.role === "ask").map((sentence) => sentence.text).join(" ")
		: question.trim();
	const wanted = stemsOf(asked);
	const rarity = (key: string) => Math.log((sentences.length + 1) / (sentences.filter((sentence) => stems.get(sentence).has(key)).length + 0.5));
	const topical = sentences.filter(unremarkable).map(function(sentence) {
		const hits = [
			...wanted.keys()
		].filter((key) => stems.get(sentence).has(key));

		return {
			"sentence": sentence,
			"hits": hits,
			"score": hits.reduce((sum, key) => sum + rarity(key), 0)
		};
	}).filter(({ score }) => score > 0.5).toSorted((one, other) => other.score - one.score).slice(0, lines);

	for (const { sentence, hits } of topical) {
		sentence.tier = "highlighted";
		sentence.reason = "on-topic · " + hits.map((key) => wanted.get(key)).join(", ");
	}

	for (const sentence of sentences) {
		if (sentence.role === "ask" || sentence.role === "risk" || sentence.role === "you") {
			sentence.tier = "highlighted";
		} else if (sentence.role === "filler" || sentence.role === "note" || sentence.role === "repeat") {
			sentence.tier = "dimmed";
		}
	}

	return {
		"tree": tree,
		"sentences": sentences,
		"question": asked,
		"fingerprint": fingerprintOf(sentences)
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const reply = [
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
	const tiers = Object.fromEntries(marked.sentences.map((sentence) => [
		sentence.text,
		[sentence.tier, sentence.reason]
	]));

	assert.deepEqual(tiers, {
		"The explorer's page is published from lib on every release.": ["plain", ""],
		"Now the CI path hasn't run anywhere.": ["highlighted", "risk · hasn't run"],
		"Every release of lib has the explorer's page published.": ["dimmed", "repeats S1"],
		"It took 7 s, e.g. on this Mac.": ["plain", ""],
		"You should review `server.ts` first.": ["highlighted", "for you · you should"],
		"git push? # not tested": ["plain", ""],
		"Should I push the two commits?": ["highlighted", "ask"]
	});

	// What went wrong or wasn't done is a risk, and saying that nothing did isn't.
	assert.deepEqual(mark([
		"The push failed.",
		"It isn’t pushed.",
		"Lint has no errors.",
		"If it fails, nothing is published.",
		"It works, not only when a run reaches it.",
		"There's no need to run it.",
		"It doesn't need to be pushed, but it isn't tested."
	].join("\n\n")).sentences.map((sentence) => sentence.reason), [
		"risk · failed",
		"risk · isn't pushed",
		"",
		"",
		"",
		"",
		"risk · isn't tested"
	]);

	// An instruction is for you.
	assert.deepEqual(mark([
		"Restart debug-mcp from the app's settings.",
		"Tell me when you're signed in and I'll push the editor.",
		"I'll leave lib alone unless you say to push that too.",
		"To see it, restart debug-mcp from the app.",
		"Once it's restarted, the page reloads.",
		"Next is *Commits*."
	].join("\n\n")).sentences.map((sentence) => sentence.role), [
		"you",
		"you",
		"you",
		"you",
		"detail",
		"detail"
	]);

	// A progress note is dimmed but for what it needs from you, and the answer that says it again isn't.
	assert.deepEqual(mark([
		{ "text": "The explorer's page is published from lib on every release. The push failed.", "note": true },
		{ "text": "The explorer's page is published from lib on every release.", "note": false }
	]).sentences.map((sentence) => [sentence.tier, sentence.reason]), [
		["dimmed", ""],
		["highlighted", "risk · failed"],
		["plain", ""]
	]);

	// A sentence can start with a package's name, and end inside bold or a quotation.
	assert.deepEqual(mark("**There's no README.** lib isn't checked out. It says \"for others, yet.\" Nothing else does. \"Build the hook?\" came out as a go-ahead, as in Kobak et al. (2024) and [cd.yml](.github/cd.yml).").sentences.map((sentence) => sentence.text), [
		"**There's no README.**",
		"lib isn't checked out.",
		"It says \"for others, yet.\"",
		"Nothing else does.",
		"\"Build the hook?\" came out as a go-ahead, as in Kobak et al. (2024) and [cd.yml](.github/cd.yml)."
	]);

	// Bold that holds more than a sentence is cut where they are, and each keeps its part of it.
	assert.deepEqual(mark("**It's built. The push failed** on [cd.yml](.github/cd.yml).").sentences.map((sentence) => sentence.text), [
		"**It's built.**",
		"**The push failed** on [cd.yml](.github/cd.yml)."
	]);

	// A table is marked by the cell.
	assert.deepEqual(mark("| Package | Blocked? |\n|---|---|\n| `hub` | It's published. The site isn't deployed. |").sentences.map((sentence) => [sentence.text, sentence.reason]), [
		["Package", ""],
		["Blocked?", ""],
		["`hub`", ""],
		["It's published.", ""],
		["The site isn't deployed.", "risk · isn't deployed"]
	]);

	// A question about a file is about the lines that name it, though it's named as code.
	assert.equal(mark("It built in 7 s. `cd.yml` deploys the site. Lint is clean. The page is small.\n\nShould I change `cd.yml`?").sentences[1].reason, "on-topic · cd.yml");

	// The same text always gets the same marks, and the fingerprint moves only when a mark does.
	assert.equal(mark(reply).fingerprint, marked.fingerprint);
	assert.notEqual(mark(reply, { "question": "How long did it take on this Mac?" }).fingerprint, marked.fingerprint);
}
