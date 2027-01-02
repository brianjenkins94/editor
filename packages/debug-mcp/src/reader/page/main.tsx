/** @jsxImportSource preact */
import type { ComponentChildren } from "preact";
import type { ReaderState, Requests, TurnShown } from "..";
import type { PersonAsked } from "../../person-asks";
import type { Entry } from "../keywords";
import type { Node } from "../markdown";
import type { MarkOptions, Sentence } from "../marks";
import type { Question } from "../questions";
import { Fragment, render } from "preact";
import { useEffect, useId, useMemo, useRef, useState } from "preact/hooks";
import { readerStyles } from "theme/styles/reader";
import { parse, textOf } from "../markdown";
import "@brianjenkins94/async-view";
import "@brianjenkins94/chat-log";
import "@brianjenkins94/chat-message";
import "@brianjenkins94/heading-row";
import "@brianjenkins94/inline-form";
import "@brianjenkins94/share-bar";
import "@brianjenkins94/turn-cost";
import "theme";
import "theme/components/badge";
import "theme/components/button";
import "theme/components/button-group";
import "theme/components/callout";
import "theme/components/checkbox";
import "theme/components/details";
import "theme/components/divider";
import "theme/components/input";
import "theme/components/textarea";
import "theme/components/tooltip";

readerStyles();

// What becomes of a question that goes unanswered.
type Keep = "drop" | "later" | "record";

// A question to answer later, pinned until a message of yours does.
interface Pin { "key": string; "text": string }

const POLL_MS = 1500;
const TOPIC_VARIANTS = { "work": "brand", "clarification": "warning", "decision": "success" };
const KEEP_LABELS: Record<Keep, (question: Question) => string> = {
	"record": (question) => `If it goes unanswered, it's added to ${question.feature}'s questions.`,
	"later": () => "You'll answer it later: it stays pinned at the top until you do.",
	"drop": (question) => (question.feature === ""
		? "It's about no feature, so it isn't recorded."
		: "Let it go: it isn't recorded.")
};

async function ask<Name extends keyof Requests>(name: Name, takes: Requests[Name]["takes"]): Promise<Requests[Name]["gives"]> {
	const response = await fetch(name, {
		"method": "POST",
		"body": JSON.stringify(takes)
	});
	const given = await response.json();

	if (!response.ok) {
		throw new Error(given.message);
	}

	return given;
}

type Draw = (nodes: Node[]) => ComponentChildren[];

// What each kind of Markdown is drawn as. What isn't here is drawn as what it holds.
const DRAWN: Record<string, (node: Node, draw: Draw) => ComponentChildren> = {
	"blockquote": (node, draw) => <blockquote class="wa-stack wa-gap-xs wa-body-m">{draw(node.children)}</blockquote>,
	"break": () => <br />,
	"code": (node) => <pre><code>{textOf([node])}</code></pre>,
	"emphasis": (node, draw) => <em>{draw(node.children)}</em>,
	"heading": (node, draw) => <div class="wa-heading-s">{draw(node.children)}</div>,
	"inlineCode": (node) => <code>{node.value}</code>,
	"link": (node, draw) => (/^https?:/u.test(node.url)
		? <a href={node.url} target="_blank" rel="noreferrer">{draw(node.children)}</a>
		: <span title={node.url}>{draw(node.children)}</span>),
	"list": (node, draw) => (node.ordered
		? <ol start={node.start}>{draw(node.children)}</ol>
		: <ul>{draw(node.children)}</ul>),
	"listItem": (node, draw) => <li>{draw(node.children)}</li>,
	"paragraph": (node, draw) => <div>{draw(node.children)}</div>,
	"strong": (node, draw) => <strong>{draw(node.children)}</strong>,
	"table": ({ "children": [head, ...rows] }, draw) => (
		<table>
			<thead>
				<tr>{head.children.map((cell, index) => <th key={index}>{draw(cell.children)}</th>)}</tr>
			</thead>

			<tbody>{draw(rows)}</tbody>
		</table>
	),
	"tableCell": (node, draw) => <td>{draw(node.children)}</td>,
	"tableRow": (node, draw) => <tr>{draw(node.children)}</tr>,
	"thematicBreak": () => <wa-divider />
};

function drawn(node: Node, draw: Draw): ComponentChildren {
	if (DRAWN[node.type] !== undefined) {
		return DRAWN[node.type](node, draw);
	}

	return node.children === undefined
		? textOf([node])
		: draw(node.children);
}

const inline: Draw = (nodes) => nodes.map((node, index) => <Fragment key={index}>{drawn(node, inline)}</Fragment>);

// What a reply box goes under.
const BLOCKS = new Set([
	"code",
	"heading",
	"paragraph",
	"table"
]);

function blocksIn(node: Node): Node[] {
	return BLOCKS.has(node.type)
		? [node]
		: (node.children ?? []).flatMap(blocksIn);
}

function refsIn(node: Node): string[] {
	return node.type === "sentence"
		? [node.ref]
		: (node.children ?? []).flatMap(refsIn);
}

// A node without the sentences that aren't shown. A table keeps its head and each row whole, as a cell alone says little.
function only(node: Node, shown: (ref: string) => boolean): Node | undefined {
	if (!refsIn(node).some(shown)) {
		return undefined;
	}

	if (node.type === "sentence") {
		return node;
	}

	if (node.type === "table") {
		const [head, ...rows] = node.children;

		return {
			...node,
			"children": [
				head,
				...rows.filter((row) => refsIn(row).some(shown))
			]
		};
	}

	return {
		...node,
		"children": node.children.map((child) => only(child, shown)).filter((child) => child !== undefined)
	};
}

// What the reply names that has a record, which is read by hovering over it. (a record can be long, so it's drawn when
// it's first shown)
function Keyword({ node, entry, children }: { "node": Node; "entry": Entry; "children": ComponentChildren }) {
	const id = useId();
	const [shown, setShown] = useState(false);

	return (
		<>
			{/* (its own title is empty, so the sentence's isn't shown over the record) */}
			<span id={id} class={"keyword " + node.names} tabIndex={0} title="">{children}</span>

			<wa-tooltip for={id} hide-delay="150" onwa-show={() => { setShown(true); }}>
				<div class="record wa-stack wa-gap-xs" onClick={(event) => { event.stopPropagation(); }}>
					<strong>{node.ref + " · " + entry.title}</strong>

					{node.children[0].type === "link"
						? <code>{node.children[0].url}</code>
						: null}

					{shown
						? inline(parse(entry.text).children)
						: null}
				</div>
			</wa-tooltip>
		</>
	);
}

function took(ms: number) {
	const seconds = Math.round(ms / 1000);

	return seconds < 60
		? `${String(seconds)} s`
		: seconds < 3600
			? `${String(Math.floor(seconds / 60))} min ${String(seconds % 60)} s`
			: `${String(Math.floor(seconds / 3600))} h ${String(Math.floor(seconds % 3600 / 60))} min`;
}

// What the person said, and the answer it got with what that took. (each message keeps the one element it's given)
function Exchange({ turn, children }: { "turn": TurnShown; "children": ComponentChildren }) {
	return (
		<>
			{/* WORKAROUND: an element has a `when()` of its own (EventTarget's, in Chromium), which Preact would set in the attribute's place */}
			<chat-message ref={(message: HTMLElement | null) => { message?.setAttribute("when", new Date(turn.at).toLocaleString()); }} own author="You">{turn.said}</chat-message>

			<chat-message plain author="Claude">
				<div class="wa-stack wa-gap-s">
					{children}

					<turn-cost label="This turn" note={took(turn.ms)} busy={!turn.ended} cost={turn.cost} />
				</div>
			</chat-message>
		</>
	);
}

function Answered({ answer }: { "answer": string }) {
	const tree = useMemo(() => parse(answer), [answer]);

	return <>{inline(tree.children)}</>;
}

function lookingAt({ path, line, selected }: PersonAsked["looking"]) {
	const [first] = selected;

	return `${path}:${String(first?.from ?? line)}${first === undefined || first.from === first.to
		? ""
		: `–${String(first.to)}`}`;
}

// What you asked from here, and its answer once it has one, which can come after others asked later.
function Asked({ question }: { "question": PersonAsked }) {
	const { id, at, text, looking, answer } = question;

	return (
		<>
			{/* WORKAROUND: as in Exchange */}
			<chat-message
				ref={(message: HTMLElement | null) => { message?.setAttribute("when", new Date(at).toLocaleString()); }}
				own
				author="You, from the editor"
				note={looking === undefined
					? undefined
					: lookingAt(looking)}
			>
				{text}

				<wa-button slot="actions" size="s" appearance="plain" onClick={() => { void ask("drop", { "id": id }); }}>Forget it</wa-button>
			</chat-message>

			{/* (a message takes what it holds as it's made, so an answer is one of its own) */}
			{answer === undefined
				? <chat-message key="waits" plain author="Claude" busy />
				: <chat-message key="answered" plain author="Claude"><Answered answer={answer} /></chat-message>}
		</>
	);
}

// Where you ask your agent, whatever it's doing. (the editor says which of its tabs it's in)
function AskBox({ listening }: { "listening": number }) {
	const form = useRef<HTMLElement & { "value": string }>(null);
	const [problem, setProblem] = useState("");

	useEffect(function() {
		// (one sent again as it failed is the same question)
		let key = crypto.randomUUID();

		async function send(event: Event) {
			try {
				await ask("ask", {
					"text": (event as CustomEvent<string>).detail,
					"key": key,
					"tab": new URLSearchParams(location.search).get("tab") ?? undefined
				});
				key = crypto.randomUUID();
				form.current.value = "";
				setProblem("");
			} catch (error) {
				setProblem(error.message);
			}
		}

		const element = form.current;

		element.addEventListener("send", send);

		return () => { element.removeEventListener("send", send); };
	}, []);

	return (
		<>
			<inline-form ref={form} multiline label="Ask your agent" label-hidden placeholder="Ask your agent about what you're looking at" action="Ask" problem={problem} />

			{listening === 0
				? <small class="wa-color-text-quiet">It hears with its next call to the editor. To be told as you ask, tell it once: “Subscribe to debug-mcp's questions.waiting event.”</small>
				: null}
		</>
	);
}

function wordsIn(sentences: Sentence[], tier: Sentence["tier"]) {
	return sentences.filter((sentence) => sentence.tier === tier).reduce((sum, sentence) => sum + sentence.words, 0);
}

function Meter({ sentences }: { "sentences": Sentence[] }) {
	const highlighted = wordsIn(sentences, "highlighted");
	const plain = wordsIn(sentences, "plain");
	const dimmed = wordsIn(sentences, "dimmed");
	const all = highlighted + plain + dimmed;

	return (
		<>
			<span>
				<strong>{highlighted}</strong>

				{` of ${all} words need a read`}
			</span>

			<share-bar
				label="The reply's words"
				shares={[
					{ "label": "Highlighted", "amount": highlighted, "variant": "warning" },
					{ "label": "Plain", "amount": plain, "loud": true },
					{ "label": "Dimmed", "amount": dimmed }
				]}
			/>
		</>
	);
}

function KeepBox({ keep, question, onKeep }: { "keep": Keep; "question": Question; "onKeep": (keep: Keep) => void }) {
	const box = useRef<HTMLInputElement>(null);
	const states: Keep[] = question.feature === ""
		? ["drop", "later"]
		: ["record", "later", "drop"];

	// (a click changes the box itself, so each render says again what it shows)
	useEffect(function() {
		box.current.checked = keep === "record";
		box.current.indeterminate = keep === "later";
	});

	return (
		<wa-checkbox ref={box} size="s" onChange={() => { onKeep(states[(states.indexOf(keep) + 1) % states.length]); }}>
			<small>{KEEP_LABELS[keep](question)}</small>
		</wa-checkbox>
	);
}

function ReplyBox({ label, reply, onReply }: { "label": string; "reply": string; "onReply": (reply: string) => void }) {
	return <wa-textarea size="s" rows={2} resize="auto" aria-label={"Reply to " + label} placeholder={"Reply to " + label} value={reply} onInput={(event) => { onReply((event.currentTarget as HTMLTextAreaElement).value); }} />;
}

function pinsKey(session: string) {
	return "reader.pins." + session;
}

function Reader({ state, options, onOptions }: { "state": ReaderState; "options": MarkOptions; "onOptions": (options: MarkOptions) => void }) {
	const [digest, setDigest] = useState(false);
	const [reasons, setReasons] = useState(true);
	const [hideDimmed, setHideDimmed] = useState(false);
	const [replies, setReplies] = useState<Record<string, string>>({});
	const [opened, setOpened] = useState<string[]>([]);
	const [keeps, setKeeps] = useState<Record<string, Keep>>({});
	const [pins, setPins] = useState<Pin[]>(() => JSON.parse(localStorage.getItem(pinsKey(state.session)) ?? "[]"));
	const [copied, setCopied] = useState("");

	const { turn, marked, questions } = state;
	const { sentences } = marked;
	const byRef = new Map(sentences.map((sentence) => [sentence.ref, sentence]));
	const keyOf = (sentence: Sentence) => turn.at + sentence.ref;
	const replyTo = (key: string) => (replies[key] ?? "").trim();
	const keepOf = (sentence: Sentence): Keep => keeps[keyOf(sentence)] ?? (questions[sentence.ref]?.feature === ""
		? "drop"
		: "record");
	const asks = sentences.filter((sentence) => sentence.role === "ask");
	// (one pinned from this reply is still in its place there)
	const pinned = pins.filter((pin) => !pin.key.startsWith(turn.at));
	const waiting = [
		...pinned.map((pin) => pin.key),
		...asks.map(keyOf)
	].filter((key) => replyTo(key) === "").length;

	useEffect(function() {
		localStorage.setItem(pinsKey(state.session), JSON.stringify(pins));
	}, [pins]);

	useEffect(function() {
		document.title = waiting === 0
			? "Session reader"
			: `(${waiting}) Session reader`;
	}, [waiting]);

	// Your newest message may answer what you said you'd answer later.
	useEffect(function() {
		if (pinned.length > 0) {
			ask("answered", {
				"said": turn.said,
				"questions": pinned.map((pin) => pin.text)
			}).then(function(answered) {
				const keys = answered.map((index) => pinned[index]?.key);

				setPins((now) => now.filter((pin) => !keys.includes(pin.key)));
			}, function(error: unknown) {
				console.error(error);
			});
		}
	}, [turn.at]);

	function keepAs(sentence: Sentence, keep: Keep) {
		const key = keyOf(sentence);

		setKeeps({ ...keeps, [key]: keep });
		setPins([
			...pins.filter((pin) => pin.key !== key),
			...keep === "later"
				? [
						{ "key": key, "text": sentence.text }
					]
				: []
		]);
	}

	async function copy() {
		const answered = [
			...pinned.map((pin) => ({ "key": pin.key, "text": pin.text })),
			...sentences.map((sentence) => ({
				"key": keyOf(sentence),
				"text": sentence.text
			}))
		].filter(({ key }) => replyTo(key) !== "");
		const unanswered = asks.filter((sentence) => questions[sentence.ref]?.kind === "product" && keepOf(sentence) === "record" && replyTo(keyOf(sentence)) === "").map((sentence) => questions[sentence.ref]);

		try {
			await navigator.clipboard.writeText(answered.map(({ key, text }) => text.replaceAll(/^/gmu, "> ") + "\n\n" + replyTo(key)).join("\n\n"));
			await ask("record", { "questions": unanswered });
			setPins(pins.filter((pin) => replyTo(pin.key) === ""));
			setCopied([
				`Copied ${answered.length} ${answered.length === 1
					? "reply"
					: "replies"}.`,
				...unanswered.map((question) => `Added a question to ${question.feature}.`)
			].join(" "));
		} catch (error) {
			setCopied(error.message);
		}
	}

	function drawSentence({ ref, children }: Node) {
		const sentence = byRef.get(ref);
		const key = keyOf(sentence);
		const open = () => {
			setOpened(opened.includes(key)
				? opened.filter((other) => other !== key)
				: [...opened, key]);
		};

		return (
			<span>
				{digest && sentence.tier === "highlighted"
					? <><code class="wa-color-text-quiet">{ref}</code>{" "}</>
					: null}

				<span class={`sentence ${sentence.tier === "dimmed" ? "wa-color-text-quiet" : sentence.tier}`} role="button" tabIndex={0} title={sentence.ref} onClick={open} onKeyDown={(event) => { if (event.key === "Enter") { open(); } }}>{draw(children)}</span>

				{reasons && sentence.reason !== ""
					? <>{" "}<code class="wa-color-text-quiet">{sentence.reason}</code></>
					: null}

				{" "}
			</span>
		);
	}

	function repliesUnder(block: Node) {
		return refsIn(block).map((ref) => byRef.get(ref)).filter((sentence) => sentence.role === "ask" || opened.includes(keyOf(sentence)) || replyTo(keyOf(sentence)) !== "").map(function(sentence) {
			const key = keyOf(sentence);

			return (
				<div key={key} class="wa-stack wa-gap-2xs">
					<ReplyBox label={sentence.ref} reply={replies[key] ?? ""} onReply={(reply) => { setReplies({ ...replies, [key]: reply }); }} />

					{questions[sentence.ref]?.kind === "product"
						? <KeepBox keep={keepOf(sentence)} question={questions[sentence.ref]} onKeep={(keep) => { keepAs(sentence, keep); }} />
						: null}
				</div>
			);
		});
	}

	function drawBlock(node: Node): ComponentChildren {
		if (node.type === "sentence") {
			return drawSentence(node);
		}

		if (node.type === "keyword") {
			const [named] = node.children;

			return (
				<Keyword node={node} entry={state.records[node.ref]}>
					{draw(named.type === "link"
						? named.children
						: node.children)}
				</Keyword>
			);
		}

		if (!BLOCKS.has(node.type)) {
			return drawn(node, draw);
		}

		return (
			<div class="wa-stack wa-gap-xs">
				<div class={refsIn(node).every((ref) => byRef.get(ref).role === "heading")
					? "wa-font-weight-bold"
					: ""}
				>
					{drawn(node, draw)}
				</div>

				{repliesUnder(node)}
			</div>
		);
	}

	function draw(nodes: Node[]): ComponentChildren[] {
		return nodes.map((node, index) => <Fragment key={index}>{drawBlock(node)}</Fragment>);
	}

	function drawReply() {
		if (digest) {
			return draw(blocksIn(marked.tree).map((block) => only(block, (ref) => byRef.get(ref).tier === "highlighted")).filter((block) => block !== undefined));
		}

		const tree = hideDimmed
			? only(marked.tree, (ref) => byRef.get(ref).tier !== "dimmed")
			: marked.tree;

		return draw(tree?.children ?? []);
	}

	const said = [
		...state.turns.map((each, index) => ({
			"at": Date.parse(each.at),
			"shown": (
				<Exchange key={each.at} turn={each}>
					{index < state.turns.length - 1
						? <Answered answer={each.answer} />
						: turn.replied.length === 0
							? <span class="wa-color-text-quiet">Claude hasn't replied yet.</span>
							: drawReply()}
				</Exchange>
			)
		})),
		...state.asked.map((question) => ({ "at": question.at, "shown": <Asked key={question.id} question={question} /> }))
	].toSorted((one, other) => one.at - other.at).map(({ shown }) => shown);

	return (
		<main class="reader wa-stack wa-flex-nowrap wa-gap-m">
			<heading-row
				level="1"
				heading={waiting === 0
					? "Nothing needs you"
					: waiting === 1
						? "1 needs you"
						: `${waiting} need you`}
			>
				<wa-button slot="actions" variant="brand" onClick={() => { void copy(); }}>Copy replies</wa-button>
			</heading-row>

			{copied === ""
				? null
				: <small role="status">{copied}</small>}

			<async-view problem={state.trouble} />

			{pinned.map((pin) => (
				<wa-callout key={pin.key} variant="warning">
					<div class="wa-stack wa-gap-xs">
						<div class="wa-flank:end">
							<span>
								{inline([
									parse(pin.text)
								])}
							</span>

							<wa-button size="s" appearance="plain" onClick={() => { setPins(pins.filter((other) => other.key !== pin.key)); }}>Let it go</wa-button>
						</div>

						<ReplyBox label="this" reply={replies[pin.key] ?? ""} onReply={(reply) => { setReplies({ ...replies, [pin.key]: reply }); }} />
					</div>
				</wa-callout>
			))}

			<turn-cost label="The whole session" cost={state.cost} />

			<chat-log label="The session">
				{said}
			</chat-log>

			<AskBox listening={state.listening} />

			<wa-details summary="Topics, and how the reply is marked">
				<div class="wa-stack wa-gap-m">
					<section class="wa-stack wa-gap-2xs" aria-label="Topics">
						{state.topics.map((topic) => (
							<div key={topic.at} class="wa-cluster wa-gap-xs">
								<wa-badge variant={TOPIC_VARIANTS[topic.type]}>{topic.type}</wa-badge>

								<span>{topic.name}</span>

								{topic.original === topic.name
									? null
									: <small class="wa-color-text-quiet">{"was: " + topic.original}</small>}
							</div>
						))}

						{state.reading > 0
							? <small class="wa-color-text-quiet">{`Haiku is reading ${state.reading} more…`}</small>
							: null}
					</section>

					<Meter sentences={sentences} />

					<div class="wa-cluster wa-gap-m">
						<wa-button-group label="View">
							<wa-button size="s" appearance={digest ? "outlined" : "filled"} aria-pressed={!digest} onClick={() => { setDigest(false); }}>Marked</wa-button>

							<wa-button size="s" appearance={digest ? "filled" : "outlined"} aria-pressed={digest} onClick={() => { setDigest(true); }}>Highlights only</wa-button>
						</wa-button-group>

						<wa-checkbox size="s" checked={reasons} onChange={() => { setReasons(!reasons); }}>Reasons</wa-checkbox>

						<wa-checkbox size="s" checked={hideDimmed} onChange={() => { setHideDimmed(!hideDimmed); }}>Hide dimmed</wa-checkbox>

						<wa-input size="s" label="On-topic for" placeholder="The reply's own question" value={options.question} onInput={(event) => { onOptions({ ...options, "question": (event.currentTarget as HTMLInputElement).value }); }} />

						<wa-input
							size="s"
							type="number"
							min="0"
							max="6"
							label="On-topic lines"
							value={String(options.lines)}
							onInput={(event) => {
								onOptions({
									...options,
									"lines": Number((event.currentTarget as HTMLInputElement).value)
								});
							}}
						/>

						<wa-input size="s" type="number" min="50" max="95" step="5" label="Repeat at overlap, %" value={String(Math.round(options.overlap * 100))} onChange={(event) => { onOptions({ ...options, "overlap": Number((event.currentTarget as HTMLInputElement).value) / 100 }); }} />
					</div>

					<small class="wa-color-text-quiet">{`Marks ${marked.fingerprint}: the same text and settings always get the same marks.`}</small>
				</div>
			</wa-details>
		</main>
	);
}

function App() {
	const [options, setOptions] = useState<MarkOptions>({ "question": "", "overlap": 0.7, "lines": 2 });
	const [state, setState] = useState<ReaderState>();
	const [trouble, setTrouble] = useState("");

	useEffect(function() {
		let timer: ReturnType<typeof setTimeout>;
		let current = true;

		void (async function poll() {
			try {
				const next = await ask("state", options);

				if (current) {
					setState(next);
					setTrouble("");
				}
			} catch (error) {
				if (current) {
					setTrouble(error instanceof TypeError
						? "debug-mcp isn't answering. It runs while a Claude Code session does."
						: error.message);
				}
			}

			if (current) {
				timer = setTimeout(poll, POLL_MS);
			}
		})();

		return function() {
			current = false;
			clearTimeout(timer);
		};
	}, [options]);

	return (
		<async-view busy={state === undefined && trouble === ""} problem={trouble}>
			{state === undefined
				? null
				: <Reader key={state.session} state={state} options={options} onOptions={setOptions} />}
		</async-view>
	);
}

render(<App />, document.getElementById("app"));
