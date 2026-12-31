import type { Blank, Block, Drop, Entry, Place } from "./moved";
import { component } from "theme/component";
import { blockStack as stack } from "theme/styles/block-stack";
import { variantText } from "theme/styles/components";
import { findBlock, moved, placesIn } from "./moved";
import "theme/components/button";
import "theme/components/dropdown";
import "theme/components/dropdown-item";
import "theme/components/icon";
import "theme/components/input";
import "theme/components/spinner";

export type { Blank, Block, Drop, Entry, Place };
export { moved };

// What it takes and fires: its custom-elements.json and `blockStack()`'s options are made from this.
export const definition = {
	"tag": "block-stack",
	"description": "Blocks that say what they do, one inside another, put together by dragging them from a library or from where they are.",
	"attributes": {
		"label": "What the blocks are of, for who can't see them.",
		"locked": "Nothing can be put in, moved or taken out. A blank can still be filled."
	},
	"slots": {},
	"events": {
		"block-drop": "One was put somewhere or taken out: the event's detail is the `block` that was there or the library's `entry`, and the block it goes `into` and its `index` there, before what's there now, or neither when it's taken out.",
		"block-fill": "A blank was filled: the event's detail is the `block`, which `blank` of its sentence, and the `choice` picked, by its place, or the `text` typed."
	}
} as const;

export interface Fill {
	"block": string;
	"blank": number;
	"choice"?: number;
	"text"?: string;
}

interface Item { "label": string; "hint"?: string; "icon"?: string }

interface Spot extends Place { "top": number; "bottom": number; "left": number; "right": number }

// What's being dragged, and where it'd go now: `out`, taken out.
interface Drag { "drop": Drop; "ghost": HTMLElement; "place"?: Place; "out"?: boolean }

// The block a library's entry stands for until there's a real one.
const NEW = "block-stack:new";
// How far from every place the pointer can be, in pixels, and still mean the nearest.
const REACH = 40;
// How far it goes before it's a drag and not a click.
const SLIP = 4;

const same = (one: unknown, other: unknown): boolean => JSON.stringify(one) === JSON.stringify(other);

const says = (sentence: Block["sentence"]) => sentence.map((part) => (typeof part === "string"
	? part
	: part.text)).join(" ");

function made(part: string, className = "", tag = "div"): HTMLElement {
	const element = document.createElement(tag);

	element.dataset[part] = "";
	element.className = className;

	return element;
}

function icon(name: string): HTMLElement {
	const element = document.createElement("wa-icon");

	element.setAttribute("name", name);

	return element;
}

function button(label: string, content: Node | string): HTMLElement {
	const element = document.createElement("wa-button");

	// (in the middle of a row no taller than its text: laid out as text is, it'd be on the text's baseline, and hang below)
	element.className = "wa-cluster";
	element.setAttribute("size", "s");
	element.setAttribute("aria-label", label);
	element.title = label;
	element.append(content);

	return element;
}

// A menu whose items are made as it opens: a stack has one at every place, each with the whole library.
function menu(trigger: HTMLElement, items: () => Item[], choose: (index: number) => void): HTMLElement {
	const element = document.createElement("wa-dropdown");

	trigger.slot = "trigger";
	element.setAttribute("size", "s");
	element.setAttribute("placement", "bottom-start");
	element.append(trigger);
	element.addEventListener("wa-show", function() {
		element.replaceChildren(trigger, ...items().map(function({ hint, icon: name, label }, index) {
			const item = document.createElement("wa-dropdown-item");

			item.setAttribute("value", String(index));
			item.title = hint ?? label;
			item.append(label);

			if (name !== undefined) {
				item.append(Object.assign(icon(name), { "slot": "icon" }));
			}

			return item;
		}));
	});
	element.addEventListener("wa-select", function(event) {
		event.stopPropagation();
		choose(Number((event as CustomEvent<{ "item": { "value": string } }>).detail.item.value));
	});

	return element;
}

export class BlockStack extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #library = made("library", "wa-stack wa-gap-2xs");
	readonly #stack = made("blocks", "wa-stack wa-gap-0");
	readonly #mark = made("place", "wa-border-radius-pill");
	#given: Block[] = [];
	#entries: Entry[] = [];
	// The blocks as they'll be once what was dropped is done, and which is being done to.
	#shown: Block[] = [];
	#working: string | undefined;
	// Which says why, if it's refused: something new has no block of its own to go back to.
	#answers: string | undefined;
	#refused: { "id": string; "reason": string } | undefined;
	#drag: Drag | undefined;
	#ending: AbortController | undefined;
	#elements = new Map<string, HTMLElement>();
	#topOf: ((row: number) => number) | undefined;

	public constructor() {
		super();
		this.addEventListener("pointerdown", (event) => { this.#press(event); });
		this.addEventListener("keydown", (event) => { this.#keyed(event); });
	}

	public connectedCallback(): void {
		this.classList.add(stack().className);
		this.setAttribute("role", "group");

		if (this.#stack.parentNode !== this) {
			this.append(this.#library, this.#stack);
		}

		this.#draw();
	}

	public disconnectedCallback(): void {
		this.#stop();
	}

	public attributeChangedCallback(): void {
		this.#draw();
	}

	// What's shown, from the first down. Given again once what was dropped or filled is done.
	public get blocks(): Block[] {
		return this.#given;
	}

	public set blocks(blocks: Block[]) {
		// (the same again, with nothing being done, leaves an open menu, a drag and a refusal as they are)
		if (this.#working !== undefined || !same(blocks, this.#given)) {
			this.#given = blocks;
			this.#settle();
		}
	}

	// What can be put in: beside the blocks where there's room, and in the menu at each place.
	public get library(): Entry[] {
		return this.#entries;
	}

	public set library(entries: Entry[]) {
		if (!same(entries, this.#entries)) {
			this.#entries = entries;
			this.#draw();
		}
	}

	// What was dropped or filled couldn't be: it goes back, and says why.
	public refuse(reason: string): void {
		const id = this.#answers;

		this.#settle();

		if (id !== undefined) {
			this.#refused = { "id": id, "reason": reason };
			this.#draw();
		}
	}

	// Level with something beside it: `topOf` a row's top, in pixels from this one's own, for blocks that say their rows.
	// `above` is how much of it is out of view at the top, so the library stays in it.
	public layOut(topOf: (row: number) => number, above = 0): void {
		this.#topOf = topOf;
		// eslint-disable-next-line webawesome/no-inline-styles -- dynamic geometry: in view, as what's beside it scrolls
		this.#library.style.top = `${String(Math.max(0, above))}px`;
		this.#level();
	}

	#settle(): void {
		this.#stop();
		this.#shown = this.#given;
		this.#working = undefined;
		this.#answers = undefined;
		this.#refused = undefined;
		this.#draw();
	}

	#element(id: string): HTMLElement | undefined {
		return this.#elements.get(id);
	}

	#blocks(): HTMLElement[] {
		return [...this.#stack.querySelectorAll<HTMLElement>("[data-block]")];
	}

	#draw(): void {
		if (!this.isConnected) {
			return;
		}

		// (kept by its place: a block that's moved has another id)
		const focused = this.#blocks().findIndex((element) => element.contains(document.activeElement) && document.activeElement.closest("[data-block]") === element);
		const blank = (document.activeElement?.closest("[data-blank]") as HTMLElement | null)?.dataset["blank"];
		const locked = this.hasAttribute("locked");

		this.setAttribute("aria-label", this.getAttribute("label") ?? "");
		this.setAttribute("aria-busy", String(this.#working !== undefined));
		this.#library.replaceChildren(...locked
			? []
			: this.#entries.map((entry) => this.#entry(entry)));
		this.#stack.replaceChildren(...this.#shown.map((block) => this.#block(block)));
		this.#elements = new Map(this.#blocks().map((element) => [element.dataset["block"], element]));
		this.#level();

		if (focused !== -1) {
			const element = this.#blocks()[focused] ?? this.#blocks().at(-1);

			const word = element?.querySelector(`:scope > [data-head] [data-blank="${String(blank)}"]`)?.querySelector("wa-button");

			element?.focus();
			// (one just made can't be focused until it's drawn)
			void word?.updateComplete.then(() => { word.focus(); });
		}
	}

	#entry({ hint, icon: name, id, title }: Entry): HTMLElement {
		const element = made("entry", "wa-cluster wa-flex-nowrap wa-gap-2xs wa-border-radius-m wa-neutral");

		element.dataset["entry"] = id;
		element.title = hint ?? title;
		element.append(...name === undefined
			? []
			: [icon(name)], title);

		return element;
	}

	#block(block: Block): HTMLElement {
		const { blocks, fixed, hint, icon: name, id, needs, sentence, variant } = block;
		const element = made("block", `wa-border-radius-m wa-${variant ?? "neutral"}`);
		const head = made("head", "wa-cluster wa-flex-nowrap wa-gap-2xs");
		const movable = fixed !== true && !this.hasAttribute("locked");
		const wrong = this.#refused?.id === id
			? this.#refused.reason
			: needs;

		element.dataset["block"] = id;
		element.tabIndex = 0;
		element.setAttribute("role", "group");
		element.setAttribute("aria-label", says(sentence));
		head.title = hint ?? "";

		if (movable) {
			head.dataset["grip"] = "";
		}

		if (this.#working === id) {
			element.setAttribute("aria-busy", "true");
			head.append(document.createElement("wa-spinner"));
		} else if (name !== undefined) {
			head.append(icon(name));
		}

		head.append(...sentence.map((part, index) => (typeof part === "string"
			? Object.assign(document.createElement("span"), { "textContent": part })
			: this.#blank(id, part, index))));

		if (wrong !== undefined) {
			const reason = Object.assign(document.createElement("span"), {
				"className": `wa-danger wa-caption-s wa-text-truncate ${variantText().className}`,
				"textContent": wrong,
				"title": wrong
			});

			if (this.#refused?.id === id) {
				reason.setAttribute("role", "alert");
			}

			head.append(reason);
		}

		head.append(this.#acts(block, movable));
		element.append(head);

		if (blocks !== undefined) {
			const body = made("body", "wa-stack wa-gap-0");
			const foot = made("foot", "wa-cluster wa-flex-nowrap");

			body.append(...blocks.map((each) => this.#block(each)));

			if (this.#adds()) {
				foot.append(this.#add(`Add at the end of ${says(sentence)}`, { "into": id, "index": blocks.length }));
			}

			element.append(body, foot);
		}

		return element;
	}

	#adds(): boolean {
		return this.#entries.length > 0 && !this.hasAttribute("locked");
	}

	// What can be done at a block: put another after it, or first in one that holds some, and take it out.
	#acts({ blocks, id, sentence }: Block, movable: boolean): HTMLElement {
		const acts = made("acts", "wa-cluster wa-flex-nowrap wa-gap-3xs");
		const place = blocks === undefined
			? this.#placeOf(id, 1)
			: { "into": id, "index": 0 };

		if (this.#adds() && place !== undefined) {
			acts.append(this.#add(`Add ${blocks === undefined
				? "after"
				: "first in"} ${says(sentence)}`, place));
		}

		if (movable) {
			const out = button(`Take out ${says(sentence)}`, icon("x"));

			out.setAttribute("appearance", "plain");
			out.addEventListener("click", () => { this.#put({ "block": id }); });
			acts.append(out);
		}

		return acts;
	}

	#add(label: string, place: Place): HTMLElement {
		const plus = button(label, icon("plus"));

		plus.setAttribute("appearance", "plain");

		return menu(plus, () => this.#entries.map((entry) => ({ "label": entry.title, "hint": entry.hint, "icon": entry.icon })), (index) => {
			this.#put({ "entry": this.#entries[index].id, ...place });
		});
	}

	#blank(id: string, { choices = [], input, text }: Blank, index: number): HTMLElement {
		const fill = (filled: Partial<Fill>) => {
			if (this.#working === undefined) {
				this.#working = id;
				this.#answers = id;
				this.#refused = undefined;
				this.#draw();
				this.dispatchEvent(new CustomEvent("block-fill", { "detail": { "block": id, "blank": index, ...filled } satisfies Fill }));
			}
		};
		const word = button(text, text);
		const holder = made("blank", "wa-cluster", "span");

		holder.dataset["blank"] = String(index);

		if (input === undefined) {
			holder.append(menu(word, () => choices, (choice) => { fill({ "choice": choice }); }));

			return holder;
		}

		const field = Object.assign(document.createElement("wa-input"), { "size": "s", "value": input.value, "placeholder": input.placeholder ?? "" });

		word.slot = "trigger";
		field.setAttribute("aria-label", text);
		field.addEventListener("focusout", function() {
			const typed = field.value ?? "";

			holder.replaceChildren(word);

			if (typed !== input.value) {
				fill({ "text": typed });
			}
		});
		field.addEventListener("keydown", (event) => {
			event.stopPropagation();

			if (event.key === "Enter" || event.key === "Escape") {
				field.value = event.key === "Enter"
					? field.value
					: input.value;
				// (leaving it is what fills it)
				this.#element(id)?.focus();
			}
		});
		word.addEventListener("click", function() {
			field.value = input.value;
			holder.replaceChildren(field);
			void field.updateComplete.then(function() {
				field.focus();
				field.select();
			});
		});
		holder.append(word);

		return holder;
	}

	#placeOf(id: string, past = 0): Place | undefined {
		return placesIn(this.#shown).find(({ index, into }) => findBlock(this.#shown, into).blocks[index - past]?.id === id);
	}

	#put(drop: Drop): void {
		if (this.#working !== undefined || this.hasAttribute("locked")) {
			return;
		}

		const entry = this.#entries.find(({ id }) => id === drop.entry);

		const within = drop.block === undefined
			? undefined
			: this.#placeOf(drop.block)?.into;

		this.#refused = undefined;
		this.#shown = moved(this.#given, drop, entry === undefined
			? undefined
			: { "id": NEW, "icon": entry.icon, "sentence": [entry.title] });
		// (taken out, there's nothing of it left to say it's working: what held it does)
		this.#working = drop.into === undefined
			? within ?? drop.block
			: drop.block ?? NEW;
		this.#answers = drop.block ?? drop.into;
		this.#draw();
		this.#element(this.#working)?.focus();
		this.dispatchEvent(new CustomEvent("block-drop", { "detail": drop }));
	}

	// Each block level with its rows, down from the one before it, and as tall as they are.
	#level(): void {
		const topOf = this.#topOf;
		const level = ({ blocks, from, id, to }: Block, start: number): number => {
			const element = this.#element(id);

			if (from === undefined || element === undefined) {
				return start;
			}

			const top = Math.max(start, topOf(from));
			const row = topOf(from + 1) - topOf(from);
			const bottom = Math.max(top + row, topOf(to + 1));

			if (blocks === undefined) {
				// eslint-disable-next-line webawesome/no-inline-styles -- dynamic geometry: level with its rows
				Object.assign(element.style, { "marginTop": `${String(top - start)}px`, "minHeight": `${String(bottom - top)}px` });

				return bottom;
			}

			const last = blocks.reduce((at, each) => level(each, at), top + row);
			const closes = to > (blocks.at(-1)?.to ?? from);
			const foot = element.querySelector<HTMLElement>(":scope > [data-foot]");

			foot.hidden = !closes;
			// eslint-disable-next-line webawesome/no-inline-styles -- dynamic geometry: its foot on its last row
			foot.style.marginTop = `${String(Math.max(0, topOf(to) - last))}px`;
			// eslint-disable-next-line webawesome/no-inline-styles -- dynamic geometry: level with its first
			element.style.marginTop = `${String(top - start)}px`;

			return Math.max(last, bottom);
		};

		if (topOf !== undefined) {
			this.#shown.reduce((at, block) => level(block, at), 0);
		}
	}

	#press(event: PointerEvent): void {
		const target = event.target as Element;
		const held = target.closest<HTMLElement>("[data-grip], [data-entry]");

		if (event.button !== 0 || held === null || this.#working !== undefined || target.closest("wa-button, wa-dropdown, wa-input") !== null) {
			return;
		}

		const id = held.closest<HTMLElement>("[data-block]")?.dataset["block"];
		const drop: Drop = id === undefined
			? { "entry": held.dataset["entry"] }
			: { "block": id };
		const { clientX, clientY, pointerId } = event;

		this.#stop();
		this.#ending = new AbortController();

		const { signal } = this.#ending;

		this.addEventListener("pointermove", (move) => {
			if (this.#drag === undefined && Math.hypot(move.clientX - clientX, move.clientY - clientY) > SLIP) {
				this.setPointerCapture(pointerId);
				this.#lift(drop, held);
			}

			if (this.#drag !== undefined) {
				this.#over(move);
			}
		}, { "signal": signal });
		this.addEventListener("pointerup", () => {
			const { out, place } = this.#drag ?? {};

			this.#stop();

			if (place !== undefined || out === true) {
				this.#put({ ...drop, ...place });
			}
		}, { "signal": signal });
		this.addEventListener("pointercancel", () => { this.#stop(); }, { "signal": signal });
		document.addEventListener("keydown", (key) => {
			if (key.key === "Escape" && this.#drag !== undefined) {
				key.preventDefault();
				key.stopPropagation();
				this.#stop();
			}
		}, { "capture": true, "signal": signal });
	}

	#lift(drop: Drop, held: HTMLElement): void {
		const ghost = made("ghost", "wa-cluster wa-flex-nowrap wa-gap-2xs wa-border-radius-m wa-brand");
		const block = drop.block === undefined
			? undefined
			: findBlock(this.#shown, drop.block);

		ghost.append(block === undefined
			? held.textContent
			: says(block.sentence));
		this.append(ghost);
		(held.closest<HTMLElement>("[data-block]") ?? held).dataset["dragged"] = "";
		this.#drag = { "drop": drop, "ghost": ghost };
	}

	#stop(): void {
		this.#ending?.abort();
		this.#ending = undefined;
		this.#drag?.ghost.remove();
		this.#drag = undefined;
		this.#mark.remove();

		for (const each of this.querySelectorAll<HTMLElement>("[data-dragged]")) {
			delete each.dataset["dragged"];
		}
	}

	// Where each place is: from the bottom of what's before it to the top of what's after.
	#spots(id: string | undefined): Spot[] {
		return placesIn(this.#shown, id).map(({ index, into }) => {
			const holder = this.#element(into);
			const [head, body, foot] = holder.children;
			const { left, right } = body.getBoundingClientRect();
			const top = (body.children[index - 1] ?? head).getBoundingClientRect().bottom;
			const next = body.children[index] ?? foot;

			return {
				"into": into,
				"index": index,
				"left": left,
				"right": right,
				"top": top,
				"bottom": Math.max(top, (next as HTMLElement).hidden
					? top
					: next.getBoundingClientRect().top)
			};
		});
	}

	#over({ clientX, clientY }: PointerEvent): void {
		const drag = this.#drag;
		const own = this.getBoundingClientRect();
		const library = this.#library.getBoundingClientRect();
		const { block } = drag.drop;
		const from = block === undefined
			? undefined
			: this.#placeOf(block);

		// eslint-disable-next-line webawesome/no-inline-styles -- dynamic geometry: under the pointer
		Object.assign(drag.ghost.style, { "left": `${String(clientX - own.left + 8)}px`, "top": `${String(clientY - own.top + 8)}px` });
		drag.out = block !== undefined && library.width > 0 && clientX >= library.left && clientX <= library.right;
		drag.place = undefined;
		this.#mark.remove();

		if (drag.out || clientX < own.left - REACH || clientX > own.right + REACH) {
			return;
		}

		const away = ({ bottom, top }: Spot) => Math.max(top - clientY, clientY - bottom, 0);
		// (as near as one another, the one furthest in that the pointer's in is meant)
		const [nearest] = this.#spots(block).sort((one, other) => away(one) - away(other) || Number(other.left <= clientX) - Number(one.left <= clientX) || other.left - one.left);

		// (where it is already isn't somewhere to go)
		if (nearest === undefined || away(nearest) > REACH || (nearest.into === from?.into && [from.index, from.index + 1].includes(nearest.index))) {
			return;
		}

		drag.place = { "into": nearest.into, "index": nearest.index };
		// eslint-disable-next-line webawesome/no-inline-styles -- dynamic geometry: between the blocks it'd go between
		Object.assign(this.#mark.style, {
			"left": `${String(nearest.left - own.left)}px`,
			"top": `${String(nearest.top - own.top)}px`,
			"width": `${String(nearest.right - nearest.left)}px`
		});
		this.append(this.#mark);
	}

	// From the keyboard, on a block: arrows go from one to another, with Alt they take it along, and Delete takes it out.
	#keyed(event: KeyboardEvent): void {
		const target = event.target as HTMLElement;
		const id = target.dataset["block"];
		const step = { "ArrowUp": -1, "ArrowDown": 1 }[event.key];

		if (id === undefined || (step === undefined && !["Backspace", "Delete"].includes(event.key))) {
			return;
		}

		event.preventDefault();
		event.stopPropagation();

		if (step !== undefined && !event.altKey) {
			const all = this.#blocks();

			all[all.indexOf(target) + step]?.focus();
		} else if (findBlock(this.#shown, id).fixed !== true) {
			const from = this.#placeOf(id);
			const places = placesIn(this.#shown, id);
			const at = places.findIndex(({ index, into }) => into === from?.into && index === from.index);
			const place = step === undefined
				? undefined
				: places[step < 0
					? at - 1
					: at + 2];

			if (step === undefined || (at !== -1 && place !== undefined)) {
				this.#put({ "block": id, ...place });
			}
		}
	}
}

if (customElements.get("block-stack") === undefined) {
	customElements.define("block-stack", BlockStack);
}

// `<block-stack>` from its options and handlers (theme/component).
export const blockStack = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "block-stack": BlockStack }
}
