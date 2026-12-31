// The DOM side of the editor's Playwright, run where the page's DOM is (the shell, in a preview's frame), never through a
// protocol. What a locator finds, an element's state, name, text and snapshot, and whether something covers it are
// Playwright's own page script's to say (page-script.ts); the mouse, keys and focus are made here, as Chromium makes them.
//
// `run(document, op)` answers an op once: done (with its value), not yet (why: the caller waits and asks again, as
// Playwright's auto-waiting does) or an error that waiting won't fix. Everything an op carries is plain data, so it
// crosses realms and the hub: a RegExp as its source and flags.

import type { Asked, Found } from "./expect";

/** A text to match: a string, or a RegExp as its source and flags. */
export type TextMatch = string | { "source": string; "flags": string };

/** One step of a locator: what it finds within what the steps before it found (the document, first). */
export type Step =
	| { "kind": "css"; "selector": string }
	| { "kind": "role"; "role": string; "name"?: TextMatch; "exact"?: boolean; "checked"?: boolean; "disabled"?: boolean; "expanded"?: boolean; "includeHidden"?: boolean; "level"?: number; "pressed"?: boolean; "selected"?: boolean }
	| { "kind": "text" | "label" | "placeholder" | "altText" | "title"; "text": TextMatch; "exact"?: boolean }
	| { "kind": "testId"; "id": TextMatch }
	| { "kind": "nth"; "index": number }
	// (from the iframes found, into their documents: a frame locator)
	| { "kind": "frame" }
	// (what's found so far, and what these find from where it all started: Playwright's `or`)
	| { "kind": "or"; "steps": Step[] }
	| { "kind": "filter"; "hasText"?: TextMatch; "hasNotText"?: TextMatch; "has"?: Step[]; "hasNot"?: Step[]; "visible"?: boolean };

/** What to do with what a locator finds. */
export interface Op {
	"steps": Step[];
	"action": Action;
	"args"?: unknown[];
	/** Act even if it isn't visible, enabled or reachable (Playwright's `force`). */
	"force"?: boolean;
}

export type Action =
	| "count" | "allTextContents" | "allInnerTexts" | "evaluateAll"
	| "textContent" | "innerText" | "innerHTML" | "inputValue" | "getAttribute" | "boundingBox"
	| "isVisible" | "isHidden" | "isEnabled" | "isDisabled" | "isChecked" | "isEditable"
	// (an assertion, asked of what's found: expect.ts)
	| "expect"
	| "click" | "dblclick" | "hover" | "focus" | "blur" | "fill" | "clear" | "press" | "pressSequentially"
	| "check" | "uncheck" | "selectOption" | "dispatchEvent" | "scrollIntoViewIfNeeded" | "waitFor" | "evaluate" | "ariaSnapshot"
	// (the page's own, of no element: `page.mouse`, `page.keyboard`)
	| "mouse" | "keyboard";

/** An op's answer: its value; not yet, and why; or an error waiting won't fix. */
export type Outcome = { "done": true; "value"?: unknown } | { "done": false; "why": string } | { "error": string };


const windowOf = (element: Element): Window & typeof globalThis => element.ownerDocument.defaultView as Window & typeof globalThis;

// What holds `element`, across shadow roots.
function composedParent(element: Element): Element | null {
	return element.parentElement ?? (element.getRootNode() as ShadowRoot).host ?? null;
}

interface ParsedSelector { "parts": unknown[] }

// What's used of Playwright's InjectedScript.
interface Injected {
	"parseSelector": (selector: string) => ParsedSelector;
	"querySelectorAll": (selector: ParsedSelector, root: Node) => Element[];
	"elementState": (node: Node, state: string, frameVisible: boolean) => { "matches": boolean; "received": string };
	"retarget": (node: Node, behavior: string) => Element | null;
	"expectHitTarget": (point: { "x": number; "y": number }, element: Element) => "done" | { "hitTargetDescription": string };
	"previewNode": (node: Node) => string;
	"fill": (node: Node, value: string) => string;
	"selectOptions": (node: Node, options: unknown[]) => string[] | string;
	"dispatchEvent": (node: Node, type: string, init: object) => void;
	"strictModeViolationError": (selector: ParsedSelector, matches: Element[]) => Error;
	"ariaSnapshot": (node: Node, options: { "mode": string }) => string;
	"expect": (element: Element, asked: Asked, elements: Element[], frameVisible: boolean) => Promise<Found>;
	"_ariaSnapshotForExpect": () => undefined;
	"utils": {
		"isElementVisible": (element: Element) => boolean;
		"getAriaRole": (element: Element) => string | null;
		"getElementAccessibleNameText": (element: Element, includeHidden: boolean) => string;
	};
}

const OPTIONS = { "isUnderTest": false, "sdkLanguage": "javascript", "frameSeq": 0, "testIdAttributeName": "data-testid", "stableRafCount": 1, "browserName": "chromium", "shouldPrependErrorPrefix": false, "isUtilityWorld": false, "customEngines": [] };
const known = new WeakMap<Document, Injected>();
let pageScript: string | undefined;

export function usePageScript(source: string): void {
	pageScript = source;
}

// Playwright's own page script, run in the page's window, as Playwright runs it: once for each document.
function injected(document: Document): Injected {
	let script = known.get(document);

	if (script === undefined) {
		if (pageScript === undefined) {
			throw new Error("Unable to drive a page without Playwright's page script.");
		}

		const view = document.defaultView as unknown as { "eval": (code: string) => Injected };

		script = view.eval(`(() => { const module = {}; ${pageScript}; return new (module.exports.InjectedScript())(globalThis, ${JSON.stringify(OPTIONS)}); })()`);
		// (a report's picture of the page as an assertion failed, made each time it's asked again: nothing here shows it)
		script._ariaSnapshotForExpect = () => undefined;
		known.set(document, script);
	}

	return script;
}

const stateOf = (element: Element, state: string): boolean => injected(element.ownerDocument).elementState(element, state, true).matches;

export const isVisible = (element: Element): boolean => injected(element.ownerDocument).utils.isElementVisible(element);
export const isDisabled = (element: Element): boolean => stateOf(element, "disabled");
export const isEditable = (element: Element): boolean => stateOf(element, "editable");
function checkedOf(element: Element): boolean | undefined {
	try {
		return stateOf(element, "checked");
	} catch {
		return undefined;
	}
}

function quoted(text: TextMatch, exact = false): string {
	return typeof text === "string" ? `${JSON.stringify(text)}${exact ? "s" : "i"}` : regex(text);
}

function quotedValue(text: TextMatch, exact = false): string {
	return typeof text === "string" ? `"${text.replaceAll("\\", "\\\\").replaceAll("\"", "\\\"")}"${exact ? "s" : "i"}` : regex(text);
}

function regex({ source, flags }: { "source": string; "flags": string }): string {
	const written = `/${source}/${flags}`;

	return /[uv]/u.test(flags) ? written : written.replaceAll(/(^|[^\\])(\\\\)*(["'`])/gu, "$1$2\\$3").replaceAll(">>", "\\>\\>");
}

const ATTRIBUTES = { "placeholder": "placeholder", "altText": "alt", "title": "title" };

// A step as Playwright writes it in a selector.
function partsOf(step: Step): string[] {
	switch (step.kind) {
		case "css": return [step.selector];
		case "role": {
			const { name, exact, includeHidden, checked, disabled, selected, expanded, level, pressed } = step;
			const states = Object.entries({ checked, disabled, selected, expanded, "include-hidden": includeHidden, level }).filter(([, value]) => value !== undefined).map(([key, value]) => `[${key}=${String(value)}]`);

			return [`internal:role=${step.role}${states.join("")}${name === undefined ? "" : `[name=${quotedValue(name, exact)}]`}${pressed === undefined ? "" : `[pressed=${String(pressed)}]`}`];
		}
		case "text":
		case "label": return [`internal:${step.kind}=${quoted(step.text, step.exact)}`];
		case "placeholder":
		case "altText":
		case "title": return [`internal:attr=[${ATTRIBUTES[step.kind]}=${quotedValue(step.text, step.exact)}]`];
		case "testId": return [`internal:testid=[data-testid=${quotedValue(step.id, true)}]`];
		case "nth": return [`nth=${String(step.index)}`];
		case "or": return [`internal:or=${JSON.stringify(selectorOf(step.steps))}`];
		case "filter": return [
			...step.hasText === undefined ? [] : [`internal:has-text=${quoted(step.hasText)}`],
			...step.hasNotText === undefined ? [] : [`internal:has-not-text=${quoted(step.hasNotText)}`],
			...step.has === undefined ? [] : [`internal:has=${JSON.stringify(selectorOf(step.has))}`],
			...step.hasNot === undefined ? [] : [`internal:has-not=${JSON.stringify(selectorOf(step.hasNot))}`],
			...step.visible === undefined ? [] : [`visible=${String(step.visible)}`]
		];
		default: throw new Error("A frame can't be within a filter.");
	}
}

const selectorOf = (steps: Step[]): string => steps.flatMap(partsOf).join(" >> ");

export function resolve(document: Document, steps: Step[]): Element[] {
	const frame = steps.findLastIndex((step) => step.kind === "frame");
	const inside = steps.slice(frame + 1);
	const roots = frame === -1 ? [document] : resolve(document, steps.slice(0, frame)).map((each) => (each as HTMLIFrameElement).contentDocument).filter((each) => each !== null);

	return inside.length === 0 ? roots.map((root) => root.documentElement) : roots.flatMap((root) => {
		const script = injected(root);

		return script.querySelectorAll(script.parseSelector(selectorOf(inside)), root);
	});
}

const describe = (element: Element): string => injected(element.ownerDocument).previewNode(element);

/** What a click is given, as Playwright's: `position` is from the element's top left, inside its border. */
export interface ClickOptions { "button"?: MouseButton; "clickCount"?: number; "modifiers"?: string[]; "position"?: { "x": number; "y": number }; /** The keys its page's keyboard holds. */ "held"?: string[] }

// Where a pointer goes for `element`: its middle, or where it's asked to.
function pointOf(element: Element, position?: ClickOptions["position"]): { "x": number; "y": number } {
	const { left, top, width, height } = element.getBoundingClientRect();

	return position === undefined ? { "x": left + width / 2, "y": top + height / 2 } : { "x": left + element.clientLeft + position.x, "y": top + element.clientTop + position.y };
}

/** Why `element` can't take a pointer action now, or undefined when it can: it isn't visible, it's disabled, or
 *  something else is on top of where the pointer goes. Scrolled into view first. */
function notActionable(element: Element, needsEnabled: boolean, position?: ClickOptions["position"]): string | undefined {
	if (!isVisible(element)) {
		return `${describe(element)} isn't visible`;
	}

	if (needsEnabled && isDisabled(element)) {
		return `${describe(element)} is disabled`;
	}

	// (only if it's out of view, as Playwright's: scrolling regardless moves every ancestor, across frames too)
	const seen = element.getBoundingClientRect();
	const view = windowOf(element);

	if (seen.top < 0 || seen.left < 0 || seen.bottom > view.innerHeight || seen.right > view.innerWidth) {
		element.scrollIntoView({ "block": "center", "inline": "center" });
	}

	const { x, y } = pointOf(element, position);

	// (nothing's there for a pointer to hit, as below a page that doesn't scroll)
	if (x < 0 || y < 0 || x > view.innerWidth || y > view.innerHeight) {
		return `${describe(element)} is outside of the viewport`;
	}

	const coveredBy = (): string | undefined => {
		const script = injected(element.ownerDocument);
		const hit = script.expectHitTarget(pointOf(element, position), script.retarget(element, "button-link") as Element);

		return hit === "done" ? undefined : hit.hitTargetDescription;
	};

	if (coveredBy() !== undefined) {
		// (scrolled out of a scrolling box, in view of the window: scrolled to, as Playwright does when a click is blocked)
		element.scrollIntoView({ "block": "center", "inline": "center" });

		const cover = coveredBy();

		if (cover !== undefined) {
			return `${cover} is on top of ${describe(element)}`;
		}
	}

	return undefined;
}

// What a pointer at a point hits: into shadow roots, for what's really there.
function hitAtPoint(document: Document, x: number, y: number): Element | null {
	let hit = document.elementFromPoint(x, y);

	// (the browser answers with the host: on into its shadow root, for what's really there)
	for (let inside = hit?.shadowRoot?.elementFromPoint(x, y); inside !== null && inside !== undefined && inside !== hit; inside = hit?.shadowRoot?.elementFromPoint(x, y)) {
		hit = inside;
	}

	return slotOfText(hit, x, y) ?? hit;
}

/** The slot drawing the text at a point, when `host` has it as its own text: where the browser sends a pointer's events,
 *  so a button in the shadow root around the slot hears them, though it answers the point with the host. */
function slotOfText(host: Element | null, x: number, y: number): Element | undefined {
	const slots = host?.shadowRoot?.querySelectorAll("slot") ?? [];

	return Array.from(slots).find((slot) => slot.assignedNodes().some((node) => {
		if (node.nodeType !== 3) {
			return false;
		}

		const range = (node.ownerDocument as Document).createRange();

		range.selectNode(node);

		return Array.from(range.getClientRects()).some((box) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom);
	}));
}

// What takes the focus as a pointer goes down on what's in it.
const FOCUSABLE = "[tabindex], a[href], button, input, select, textarea, [contenteditable='true']";

// What holds `element` as it's drawn: the slot it's in, before what it's written in.
const drawnParent = (element: Element): Element | null => element.assignedSlot ?? composedParent(element);

function focusableAround(element: Element): HTMLElement | null {
	for (let at: Element | null = element; at !== null; at = drawnParent(at)) {
		if (at.matches(FOCUSABLE)) {
			return at as HTMLElement;
		}
	}

	return null;
}

export type MouseButton = "left" | "middle" | "right";
/** What a mouse does at a point: the button it's about, which are held, and which click of a run of them it is. */
export interface MouseMove { "type": "move" | "down" | "up" | "wheel"; "x": number; "y": number; "button"?: MouseButton; "held"?: MouseButton[]; "count"?: number; "deltaX"?: number; "deltaY"?: number; "modifiers"?: string[] }

const BUTTONS: Record<MouseButton, { "button": number; "mask": number }> = { "left": { "button": 0, "mask": 1 }, "middle": { "button": 1, "mask": 4 }, "right": { "button": 2, "mask": 2 } };
// (Windows opens a context menu as the button is let go, others as it goes down)
const menuOnUp = (): boolean => /Win/u.test(globalThis.navigator?.platform ?? "");

interface Mouse { "over": Element | null; "pressed": Element | null; "asked": Element | null; "captured": Element | null }

// Where each document's mouse is, what it went down on, and what has it captured, or has asked to from its next event.
const mice = new WeakMap<Document, Mouse>();

function mouseOf(document: Document): Mouse {
	const at = mice.get(document) ?? { "over": null, "pressed": null, "asked": null, "captured": null };

	mice.set(document, at);

	return at;
}

const capturing = new WeakSet<Window>();

// The browser refuses to give a pointer it never saw go down, so while this mouse is down it's this that gives it. A
// person's, which has the same id, is the browser's still.
function giveCapture(view: Window & typeof globalThis): void {
	const { prototype } = view.Element;
	const { hasPointerCapture, releasePointerCapture, setPointerCapture } = prototype;
	const ours = (element: Element, id: number): Mouse | undefined => {
		const at = mice.get(element.ownerDocument);

		return id === POINTER && at !== undefined && at.pressed !== null ? at : undefined;
	};

	if (capturing.has(view)) {
		return;
	}

	capturing.add(view);
	prototype.setPointerCapture = function(id) {
		const at = ours(this, id);

		if (at === undefined) {
			setPointerCapture.call(this, id);
		} else {
			at.asked = this;
		}
	};
	prototype.releasePointerCapture = function(id) {
		const at = ours(this, id);

		if (at === undefined) {
			releasePointerCapture.call(this, id);
		} else if (at.asked === this) {
			at.asked = null;
		}
	};
	prototype.hasPointerCapture = function(id) {
		const at = ours(this, id);

		return at === undefined ? hasPointerCapture.call(this, id) : at.asked === this;
	};
}

function lineOf(element: Element | null): Element[] {
	const line: Element[] = [];

	for (let at = element; at !== null; at = composedParent(at)) {
		line.push(at);
	}

	return line;
}

const frameIn = (element: Element | null): Document | null => (element?.tagName === "IFRAME" ? (element as HTMLIFrameElement).contentDocument : null);

// A point of `frame`'s page as its own document has it.
function pointIn(frame: Element, x: number, y: number): { "x": number; "y": number } {
	const box = frame.getBoundingClientRect();
	const style = windowOf(frame).getComputedStyle(frame);

	return { "x": x - box.left - frame.clientLeft - Number.parseFloat(style.paddingLeft), "y": y - box.top - frame.clientTop - Number.parseFloat(style.paddingTop) };
}

// The mouse's id as a pointer, which is the browser's own mouse's too.
const POINTER = 1;

type Send = (to: EventTarget, name: string, more?: MouseEventInit) => boolean;

// What sends `document`'s elements a mouse's events as `move` has it, a pointer's too.
function sender(document: Document, { type, x, y, "button": named = "left", held = [], modifiers = [] }: MouseMove): Send {
	const view = document.defaultView as Window & typeof globalThis;
	const button = type === "move" ? 0 : BUTTONS[named].button;
	const buttons = held.reduce((mask, each) => mask | BUTTONS[each].mask, 0);

	return (to, name, more = {}) => {
		const init = { "bubbles": true, "cancelable": true, "composed": true, "clientX": x, "clientY": y, "button": button, "buttons": buttons, "view": view, ...flagsOf(modifiers), ...more };

		return to.dispatchEvent(name.includes("pointer")
			? new view.PointerEvent(name, { ...init, "button": ["pointerdown", "pointerup", "lostpointercapture"].includes(name) ? button : -1, "detail": 0, "pointerId": POINTER, "pointerType": "mouse", "isPrimary": true })
			: new view.MouseEvent(name, init));
	};
}

// The mouse gone from what it was over in `document` to `target`, or out of the document.
function mouseOver(document: Document, target: Element | null, move: MouseMove): void {
	const at = mouseOf(document);
	// (a page written over keeps its document, not what the mouse was over)
	const from = at.over?.isConnected === true ? at.over : null;

	at.over = target;

	if (from === target) {
		return;
	}

	const send = sender(document, move);
	const inside = frameIn(from);
	const left = from === null ? [] : [...lineOf(from), document];
	const entered = target === null ? [] : [...lineOf(target), document];

	if (inside !== null) {
		mouseOver(inside, null, { ...move, ...pointIn(from as Element, move.x, move.y) });
	}

	for (const kind of ["pointer", "mouse"]) {
		if (from !== null) {
			send(from, `${kind}out`, { "relatedTarget": target });
		}

		for (const each of left.filter((element) => !entered.includes(element))) {
			send(each, `${kind}leave`, { "bubbles": false, "cancelable": false, "relatedTarget": target });
		}

		if (target !== null) {
			send(target, `${kind}over`, { "relatedTarget": from });
		}

		for (const each of entered.filter((element) => !left.includes(element)).reverse()) {
			send(each, `${kind}enter`, { "bubbles": false, "cancelable": false, "relatedTarget": from });
		}
	}
}

// What a wheel turned over `element` scrolls: the nearest thing around it that can go that way.
function scrolledFrom(element: Element, deltaX: number, deltaY: number): Element | null {
	const view = windowOf(element);
	const goes = (at: number, delta: number, most: number): boolean => (delta < 0 ? at > 0 : delta > 0 && at < most - 1);
	const root = element.ownerDocument.scrollingElement;

	return lineOf(element).find((each) => {
		const { overflowX, overflowY } = view.getComputedStyle(each);
		const free = (overflow: string): boolean => each === root || overflow === "auto" || overflow === "scroll";

		return (free(overflowY) && goes(each.scrollTop, deltaY, each.scrollHeight - each.clientHeight)) || (free(overflowX) && goes(each.scrollLeft, deltaX, each.scrollWidth - each.clientWidth));
	}) ?? null;
}

// What was asked of the mouse's capture is so from its next event on, and what had it and what has it are told.
function capture(document: Document, send: Send): Element | null {
	const at = mouseOf(document);
	const had = at.captured;

	at.asked = at.asked?.isConnected === true ? at.asked : null;

	if (had !== at.asked) {
		at.captured = at.asked;

		if (had !== null) {
			send(had.isConnected ? had : document, "lostpointercapture", { "cancelable": false });
		}

		if (at.captured !== null) {
			send(at.captured, "gotpointercapture", { "cancelable": false });
		}
	}

	return at.captured;
}

// The mouse moved to a point, a button of its put down or let go there, or its wheel turned, with the events a real one
// sends what's under it, into the frame that's there.
function mouse(document: Document, move: MouseMove): Outcome {
	const { type, x, y, "button": named = "left", count = 1, deltaX = 0, deltaY = 0 } = move;
	const view = document.defaultView as Window & typeof globalThis;
	const send = sender(document, move);
	const target = capture(document, send) ?? hitAtPoint(document, x, y) ?? document.documentElement;

	if (type === "move") {
		mouseOver(document, target, move);
	}

	if (target.tagName === "IFRAME") {
		const inside = frameIn(target);

		return inside === null ? { "error": "The mouse can't go into a frame from another site." } : mouse(inside, { ...move, ...pointIn(target, x, y) });
	}

	const at = mouseOf(document);

	if (type === "move") {
		send(target, "pointermove");
		send(target, "mousemove");
	} else if (type === "wheel") {
		const event = new view.WheelEvent("wheel", { "bubbles": true, "cancelable": true, "composed": true, "clientX": x, "clientY": y, "view": view, ...flagsOf(move.modifiers), "deltaX": deltaX, "deltaY": deltaY });

		if (target.dispatchEvent(event)) {
			scrolledFrom(target, deltaX, deltaY)?.scrollBy({ "left": deltaX, "top": deltaY, "behavior": "instant" });
		}
	} else if (type === "down") {
		at.pressed = target;
		giveCapture(view);
		send(target, "pointerdown");

		if (send(target, "mousedown", { "detail": count })) {
			const takes = focusableAround(target);

			// (what can't take the focus loses it for what had it)
			if (takes === null) {
				(document.activeElement as HTMLElement | null)?.blur();
			} else {
				takes.focus();
			}
		}

		if (named === "right" && !menuOnUp()) {
			send(target, "contextmenu");
		}
	} else {
		send(target, "pointerup");
		send(target, "mouseup", { "detail": count });

		// (a click is on what holds both where it went down and where it was let go)
		const pressed = lineOf(at.pressed);
		const clicked = lineOf(target).find((element) => pressed.includes(element));
		const { captured } = at;

		at.pressed = null;
		at.asked = null;
		capture(document, send);

		if (clicked !== undefined) {
			send(clicked, named === "left" ? "click" : "auxclick", { "detail": count });

			if (named === "left" && count === 2) {
				send(clicked, "dblclick", { "detail": count });
			}
		}

		// (what had it captured wasn't what's under it)
		if (captured !== null) {
			mouseOver(document, hitAtPoint(document, x, y) ?? document.documentElement, { ...move, "type": "move" });
		}

		if (named === "right" && menuOnUp()) {
			send(target, "contextmenu");
		}
	}

	return { "done": true };
}

// A pointer gone to `element` and clicked there, as many times as it's asked, with just the keys it's asked with held.
function pointAt(element: Element, { button = "left", clickCount = 0, held = [], modifiers = held, position }: ClickOptions = {}): void {
	const document = element.ownerDocument;
	const at = { ...pointOf(element, position), "button": button, "modifiers": modifiers };
	const wanted = modifiers.map(modifierOf);
	const down = held.map(modifierOf);
	const change = (from: string[], to: string[]): void => {
		const now = [...from];

		for (const name of from.filter((each) => !to.includes(each))) {
			now.splice(now.indexOf(name), 1);
			keyUp(document, keyNamed(name, false)!, now);
		}

		for (const name of to.filter((each) => !from.includes(each))) {
			now.push(name);
			keyDown(document, document, keyNamed(name, false)!, now);
		}
	};

	change(down, wanted);
	mouse(document, { ...at, "type": "move" });

	for (let count = 1; count <= clickCount; count += 1) {
		mouse(document, { ...at, "type": "down", "held": [button], "count": count });
		mouse(document, { ...at, "type": "up", "count": count });
	}

	change(wanted, down);
}

/** Set a form control's value as typing would, so a framework watching the element sees it: through its prototype's
 *  setter (React tracks the instance's), then input and change. */
function setValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
	const view = windowOf(element);
	const prototype = element.tagName === "TEXTAREA" ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype;

	Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(element, value);
	element.dispatchEvent(new view.InputEvent("input", { "bubbles": true, "composed": true, "inputType": "insertText", "data": value }));
	element.dispatchEvent(new view.Event("change", { "bubbles": true }));
}

type Field = HTMLInputElement | HTMLTextAreaElement;

// The inputs a key doesn't type into.
const CLICKED = new Set(["button", "checkbox", "color", "file", "image", "radio", "range", "reset", "submit"]);

const fieldIn = (element: Element): Field | undefined => (element.tagName === "TEXTAREA" || (element.tagName === "INPUT" && !CLICKED.has((element as HTMLInputElement).type)) ? element as Field : undefined);
const isTyped = (element: Element): boolean => (fieldIn(element) !== undefined ? !(element as Field).readOnly : (element as HTMLElement).isContentEditable);

// Whether its page lets something be typed, as it's asked before it is.
const allowed = (element: Element, inputType: string, data: string | null = null): boolean => element.dispatchEvent(new (windowOf(element).InputEvent)("beforeinput", { "bubbles": true, "cancelable": true, "composed": true, "inputType": inputType, "data": data }));

// An edit of the browser's own, at the caret, which its page hears of as it does of a person's: asked first, then told.
function edited(element: Element, command: string, inputType: string, data: string | null = null): void {
	if (allowed(element, inputType, data)) {
		element.ownerDocument.execCommand(command, false, data ?? undefined);
	}
}

/** What's used of an EditContext (not in TypeScript's DOM yet). */
interface TextContext extends EventTarget { "selectionStart": number; "selectionEnd": number; "updateText": (start: number, end: number, text: string) => void; "updateSelection": (start: number, end: number) => void }

// An EditContext's element (Monaco's) takes its text from the browser, not from key events: what the browser does for a
// real key, it updates the context's text and tells it.
function typedInto(context: TextContext, element: Element, text: string): void {
	const view = windowOf(element) as unknown as { "TextUpdateEvent": new (type: string, init: Record<string, unknown>) => Event } & typeof globalThis;
	const { "selectionStart": start, "selectionEnd": end } = context;
	const after = start + text.length;

	if (allowed(element, "insertText", text)) {
		context.updateText(start, end, text);
		context.updateSelection(after, after);
		context.dispatchEvent(new view.TextUpdateEvent("textupdate", { "text": text, "updateRangeStart": start, "updateRangeEnd": end, "selectionStart": after, "selectionEnd": after }));
	}
}

const contextOf = (element: Element): TextContext | undefined => (element as HTMLElement & { "editContext"?: TextContext | null }).editContext ?? undefined;

/** Whether `ControlOrMeta` means Meta here, as Playwright's. */
const onMac = (): boolean => /Mac/u.test(globalThis.navigator?.platform ?? "");

/** What a real key sends for what it types, on a US keyboard as Playwright's: each pair the key's two characters, its `code`
 *  and its legacy `keyCode`. Not the character's own code: 46, `.`'s, is Delete's keyCode, and 34, `"`'s, PageDown's. */
const PAIRS: [string, string, number][] = [
	["1!", "Digit1", 49], ["2@", "Digit2", 50], ["3#", "Digit3", 51], ["4$", "Digit4", 52], ["5%", "Digit5", 53],
	["6^", "Digit6", 54], ["7&", "Digit7", 55], ["8*", "Digit8", 56], ["9(", "Digit9", 57], ["0)", "Digit0", 48],
	[";:", "Semicolon", 186], ["=+", "Equal", 187], [",<", "Comma", 188], ["-_", "Minus", 189], [".>", "Period", 190], ["/?", "Slash", 191],
	["`~", "Backquote", 192], ["[{", "BracketLeft", 219], ["\\|", "Backslash", 220], ["]}", "BracketRight", 221], ["'\"", "Quote", 222], [" ", "Space", 32],
	...Array.from("abcdefghijklmnopqrstuvwxyz", (letter): [string, string, number] => [letter + letter.toUpperCase(), `Key${letter.toUpperCase()}`, letter.toUpperCase().codePointAt(0)!])
];
// (F1 to F12 are 112 to 123)
const NAMED: Record<string, number> = { "Enter": 13, "Tab": 9, "Escape": 27, "Backspace": 8, "PageUp": 33, "PageDown": 34, "End": 35, "Home": 36, "ArrowLeft": 37, "ArrowUp": 38, "ArrowRight": 39, "ArrowDown": 40, "Insert": 45, "Delete": 46, ...Object.fromEntries(Array.from({ "length": 12 }, (_, index) => [`F${String(index + 1)}`, 112 + index])) };
const MODIFIERS = { "Control": { "flag": "ctrlKey", "keyCode": 17 }, "Shift": { "flag": "shiftKey", "keyCode": 16 }, "Alt": { "flag": "altKey", "keyCode": 18 }, "Meta": { "flag": "metaKey", "keyCode": 91 } } as const;

type Modifier = keyof typeof MODIFIERS;

const modifierOf = (name: string): string => (name === "ControlOrMeta" ? onMac() ? "Meta" : "Control" : name);

function flagsOf(modifiers: string[] = []): Partial<Record<"ctrlKey" | "shiftKey" | "altKey" | "metaKey", true>> {
	return Object.fromEntries(modifiers.map((name) => [MODIFIERS[modifierOf(name) as Modifier].flag, true]));
}

interface Key { "key": string; "code": string; "keyCode": number; "location": number }

// A key by the name Playwright has for it, its character's or its `code`, with Shift held or not; undefined, no key.
function keyNamed(name: string, shifted: boolean): Key | undefined {
	const known = modifierOf(name === "\n" || name === "\r" ? "Enter" : name);

	if (known in MODIFIERS) {
		return { "key": known, "code": `${known}Left`, "keyCode": MODIFIERS[known as Modifier].keyCode, "location": 1 };
	}

	if (known in NAMED) {
		return { "key": known, "code": known, "keyCode": NAMED[known], "location": 0 };
	}

	const [characters, code, keyCode] = PAIRS.find((pair) => pair[1] === known || (known.length === 1 && pair[0].includes(known))) ?? [];

	if (characters === undefined) {
		// (one no key types is typed all the same)
		return known.length === 1 ? { "key": known, "code": "", "keyCode": 0, "location": 0 } : undefined;
	}

	return { "key": known.length === 1 ? known : shifted ? characters.at(-1)! : characters[0], "code": code, "keyCode": keyCode, "location": 0 };
}

type Direction = "backward" | "forward";

// How far a key moves the caret, and with Control (Alt or Meta on a Mac) held.
const CARET: Record<string, [Direction, string, string]> = {
	"ArrowLeft": ["backward", "character", "word"],
	"ArrowRight": ["forward", "character", "word"],
	"ArrowUp": ["backward", "line", "paragraph"],
	"ArrowDown": ["forward", "line", "paragraph"],
	"Home": ["backward", "lineboundary", "documentboundary"],
	"End": ["forward", "lineboundary", "documentboundary"],
	"PageUp": ["backward", "line", "line"],
	"PageDown": ["forward", "line", "line"]
};

// How far a key scrolls what isn't typed into, in px, or as a share of what's in view.
const SCROLLS: Record<string, (view: Element) => [number, number]> = {
	"ArrowLeft": () => [-40, 0],
	"ArrowRight": () => [40, 0],
	"ArrowUp": () => [0, -40],
	"ArrowDown": () => [0, 40],
	"Home": ({ scrollHeight }) => [0, -scrollHeight],
	"End": ({ scrollHeight }) => [0, scrollHeight],
	"PageUp": ({ clientHeight }) => [0, -clientHeight * 0.875],
	"PageDown": ({ clientHeight }) => [0, clientHeight * 0.875],
	" ": ({ clientHeight }) => [0, clientHeight * 0.875]
};

function moveCaret(element: Element, key: string, { shiftKey, ctrlKey, altKey, metaKey }: KeyboardEventInit): void {
	const [direction, step, further] = CARET[key];
	const page = key.startsWith("Page") ? Math.max(1, Math.floor(element.clientHeight / (Number.parseFloat(windowOf(element).getComputedStyle(element).lineHeight) || 16)) - 1) : 1;

	for (let count = 0; count < page; count += 1) {
		element.ownerDocument.getSelection()?.modify(shiftKey === true ? "extend" : "move", direction, onMac() && metaKey === true ? "lineboundary" : (onMac() ? altKey : ctrlKey) === true ? further : step);
	}
}

// The next option, radio or step a key goes to, told as a person's choice is; false where the key does nothing of the kind.
function chosenBy(element: Element, key: string): boolean {
	const view = windowOf(element);
	const by = key === "ArrowDown" || key === "ArrowRight" ? 1 : key === "ArrowUp" || key === "ArrowLeft" ? -1 : 0;
	const told = (): void => {
		element.dispatchEvent(new view.Event("input", { "bubbles": true, "composed": true }));
		element.dispatchEvent(new view.Event("change", { "bubbles": true }));
	};

	if (element.tagName === "SELECT") {
		const select = element as HTMLSelectElement;
		const options = Array.from(select.options).filter((option) => !option.disabled);
		const at = key === "Home" ? 0 : key === "End" ? options.length - 1 : options.indexOf(select.options[select.selectedIndex]) + by;

		if ((by === 0 && key !== "Home" && key !== "End") || options[at] === undefined) {
			return by !== 0;
		}

		if (options[at].index !== select.selectedIndex) {
			select.selectedIndex = options[at].index;
			told();
		}

		return true;
	}

	const input = element as HTMLInputElement;

	if (element.tagName !== "INPUT" || by === 0) {
		return false;
	}

	if (input.type === "radio") {
		const group = Array.from((input.getRootNode() as Document).querySelectorAll<HTMLInputElement>("input[type=radio]")).filter((each) => each === input || (input.name !== "" && each.name === input.name && each.form === input.form && !each.disabled));
		const next = group[(group.indexOf(input) + by + group.length) % group.length];

		if (next !== input) {
			next.focus();
			next.click();
		}

		return true;
	}

	if (input.type === "range" || (input.type === "number" && key !== "ArrowLeft" && key !== "ArrowRight" && !input.readOnly)) {
		const before = input.value;

		// (up is more, whichever way an arrow to the side goes)
		if (key === "ArrowUp" || key === "ArrowRight") {
			input.stepUp();
		} else {
			input.stepDown();
		}

		const after = input.value;

		if (after !== before && input.type === "number") {
			input.value = before;
			input.value = allowed(input, "insertText", after) ? after : before;
		}

		if (input.value !== before) {
			told();
		}

		return true;
	}

	return false;
}

// A field's Enter: its form's own button clicked, or the form sent if it has none and no other field to fill.
function submitFrom(field: Element): void {
	const { form } = field as HTMLInputElement;
	const button = Array.from(form?.elements ?? []).find((each) => (each as HTMLButtonElement).type === "submit" || (each as HTMLInputElement).type === "image") as HTMLButtonElement | undefined;

	if (button !== undefined) {
		button.click();
	} else if (Array.from(form?.elements ?? []).filter((each) => each.tagName === "INPUT" && fieldIn(each) !== undefined).length === 1) {
		form?.requestSubmit();
	}
}

// What Tab goes through among `elements` and what's in them, in its order: those with a tabindex of their own first, by
// it, then the rest as they're written. A frame's page, a shadow root and a slot each have an order of their own, in the
// place of what holds them.
function tabbable(elements: Element[]): HTMLElement[] {
	const stopsIn = (each: Element[]): { "index": number; "stops": HTMLElement[] }[] => each.filter((element) => !(element as HTMLElement).inert).flatMap((element) => {
		const index = Math.max(0, (element as HTMLElement).tabIndex ?? 0) || Infinity;
		const assigned = element.tagName === "SLOT" ? (element as HTMLSlotElement).assignedElements() : [];
		const own = frameIn(element)?.children ?? element.shadowRoot?.children ?? (assigned.length > 0 ? assigned : undefined);

		if (own !== undefined) {
			const stops = tabbable(Array.from(own));

			return [{ "index": index, "stops": element.tagName !== "IFRAME" && isStop(element, stops) ? [element as HTMLElement, ...stops] : stops }];
		}

		const within = stopsIn(Array.from(element.children));

		return isStop(element, within.flatMap(({ stops }) => stops)) ? [{ "index": index, "stops": [element as HTMLElement] }, ...within] : within;
	});

	return stopsIn(elements).toSorted((one, other) => (one.index === other.index ? 0 : one.index - other.index)).flatMap(({ stops }) => stops);
}

function isStop(element: Element, within: HTMLElement[]): boolean {
	const { tabIndex } = element as HTMLElement;
	const view = windowOf(element);

	if (tabIndex < 0 && !element.hasAttribute("tabindex")) {
		// (what scrolls is a stop of its own, with none in it)
		const { overflowX, overflowY } = view.getComputedStyle(element);
		const scrolls = (overflow: string, by: number): boolean => by > 0 && (overflow === "auto" || overflow === "scroll");

		return within.length === 0 && (scrolls(overflowY, element.scrollHeight - element.clientHeight) || scrolls(overflowX, element.scrollWidth - element.clientWidth)) && element !== element.ownerDocument.body && isVisible(element);
	}

	if (tabIndex < 0 || !isVisible(element) || isDisabled(element) || element.shadowRoot?.delegatesFocus === true) {
		return false;
	}

	const { type, name, form, checked } = element as HTMLInputElement;

	// (a group of radios is one stop: the one that's chosen, or the first)
	if (element.tagName !== "INPUT" || type !== "radio" || name === "" || checked) {
		return true;
	}

	const group = Array.from((element.getRootNode() as Document).querySelectorAll<HTMLInputElement>("input[type=radio]")).filter((each) => each.name === name && each.form === form);

	return group.every((each) => !each.checked) && group[0] === element;
}

// The focus moved on by Tab, through the frames of the page that's driven, `top`, and past its end to nothing, as it goes
// to a browser's own buttons.
function tabbed(top: Document, element: Element, by: number): void {
	const stops = tabbable([top.documentElement]);
	const nowhere = element === element.ownerDocument.body || element === element.ownerDocument.documentElement;
	const own = stops.indexOf(element as HTMLElement);
	// (from what's no stop itself, to the next after it)
	const after = stops.findIndex((stop) => stop.ownerDocument === element.ownerDocument && (element.compareDocumentPosition(stop) & 4) !== 0);
	const next = nowhere ? stops.at(by > 0 ? 0 : -1) : own !== -1 ? stops[own + by] : by > 0 ? stops[after] : stops.at(after === -1 ? -1 : after - 1);

	if (next === undefined) {
		(element as HTMLElement).blur();
	} else {
		if (next.ownerDocument !== element.ownerDocument) {
			(element as HTMLElement).blur();
		}

		next.focus({ "focusVisible": true } as FocusOptions);
		(fieldIn(next) as HTMLInputElement | undefined)?.select();
	}
}

// What a key does where the focus is, once its page has let it, as a browser does it.
function does(top: Document, element: Element, key: string, init: KeyboardEventInit): void {
	const { ctrlKey, metaKey, altKey, shiftKey } = init;
	const modified = ctrlKey === true || metaKey === true || altKey === true;
	const command = (onMac() ? metaKey : ctrlKey) === true && altKey !== true;
	const context = contextOf(element);
	const typed = isTyped(element);
	const view = windowOf(element);

	if (key === "Tab") {
		if (!modified) {
			tabbed(top, element, shiftKey === true ? -1 : 1);
		}

		return;
	}

	if ((key.length === 1 || key === "Enter") && !modified) {
		const character = key === "Enter" ? 13 : key.codePointAt(0);

		if (!element.dispatchEvent(new view.KeyboardEvent("keypress", { ...init, "keyCode": character, "charCode": character, "which": character }))) {
			return;
		}
	}

	if (context !== undefined) {
		if (key.length === 1 && !modified) {
			typedInto(context, element, key);
		} else if (key === "Enter" && !modified) {
			allowed(element, "insertParagraph");
		}
	} else if (key === "Enter") {
		if (element.tagName === "INPUT") {
			if (fieldIn(element) === undefined || allowed(element, "insertLineBreak")) {
				submitFrom(element);
			}
		} else if (["BUTTON", "A", "SUMMARY"].includes(element.tagName)) {
			(element as HTMLElement).click();
		} else if (typed) {
			edited(element, element.tagName === "TEXTAREA" || shiftKey === true ? "insertLineBreak" : "insertParagraph", element.tagName === "TEXTAREA" || shiftKey === true ? "insertLineBreak" : "insertParagraph");
		}
	} else if (command && key.toLowerCase() === "a") {
		element.ownerDocument.execCommand("selectAll");
	} else if (typed && command && key.toLowerCase() === "z") {
		edited(element, shiftKey === true ? "redo" : "undo", shiftKey === true ? "historyRedo" : "historyUndo");
	} else if (typed && command && key.toLowerCase() === "y") {
		edited(element, "redo", "historyRedo");
	} else if ((typed || fieldIn(element) !== undefined) && key.length === 1 && !modified) {
		edited(element, "insertText", "insertText", key);
	} else if (typed && (key === "Backspace" || key === "Delete")) {
		const back = key === "Backspace";
		const word = (onMac() ? altKey : ctrlKey) === true;

		if (word && (fieldIn(element) === undefined ? element.ownerDocument.getSelection()?.isCollapsed : fieldIn(element)?.selectionStart === fieldIn(element)?.selectionEnd) === true) {
			element.ownerDocument.getSelection()?.modify("extend", back ? "backward" : "forward", "word");
		}

		edited(element, back ? "delete" : "forwardDelete", `delete${word ? "Word" : "Content"}${back ? "Backward" : "Forward"}`);
	} else if (chosenBy(element, key)) {
		// (a control's own)
	} else if (key in CARET && (fieldIn(element) !== undefined || typed)) {
		moveCaret(element, key, init);
	} else if (key === "Escape") {
		(Array.from(element.ownerDocument.querySelectorAll<HTMLDialogElement>("dialog:modal")).at(-1) as HTMLDialogElement & { "requestClose"?: () => void } | undefined)?.requestClose?.();
	} else if (key in SCROLLS && !modified && !isClicked(element)) {
		const [left, top] = SCROLLS[key](element.ownerDocument.scrollingElement ?? element);
		const sign = key === " " && shiftKey === true ? -1 : 1;

		scrolledFrom(element, left, top * sign)?.scrollBy({ "left": left, "top": top * sign, "behavior": "instant" });
	}
}

// (what's clicked as Space is let go)
const isClicked = (element: Element): boolean => element.tagName === "BUTTON" || element.tagName === "SUMMARY" || (element.tagName === "INPUT" && CLICKED.has((element as HTMLInputElement).type));

// Whether a page let the last key put down do what it does.
const proceeded = new WeakMap<Document, boolean>();

function keyEvent(document: Document, type: "keydown" | "keyup", { key, code, keyCode, location }: Key, modifiers: string[], repeat: boolean): { "element": Element; "init": KeyboardEventInit; "proceeds": boolean } {
	const element = focused(document);
	const view = windowOf(element);
	const init = { "key": key, "bubbles": true, "cancelable": true, "composed": true, "code": code, "keyCode": keyCode, "which": keyCode, "location": location, "repeat": repeat, "view": view, "ctrlKey": false, "shiftKey": false, "altKey": false, "metaKey": false, ...flagsOf(modifiers) };

	return { "element": element, "init": init, "proceeds": element.dispatchEvent(new view.KeyboardEvent(type, init)) };
}

function keyDown(top: Document, document: Document, key: Key, modifiers: string[], repeat = false): void {
	const { element, init, proceeds } = keyEvent(document, "keydown", key, modifiers, repeat);

	proceeded.set(document, proceeds);

	if (proceeds) {
		does(top, element, key.key, init);
	}
}

function keyUp(document: Document, key: Key, modifiers: string[]): void {
	const { element, proceeds } = keyEvent(document, "keyup", key, modifiers, false);

	if (proceeds && key.key === " " && proceeded.get(document) === true && isClicked(element)) {
		(element as HTMLElement).click();
	}
}

// What `page.keyboard` asks, on what has the focus, with the modifiers its page holds: keys pressed, put down or let go,
// each with those of its own (`Control+Shift+a`), and text typed, a key at a time, or put in whole.
function keyboard(top: Document, document: Document, [call, text, holding, repeat]: ["press" | "type" | "insertText" | "down" | "up", string, string[], boolean?]): Outcome {
	if (call === "insertText") {
		const element = focused(document);
		const context = contextOf(element);

		if (context === undefined) {
			edited(element, "insertText", "insertText", text);
		} else {
			typedInto(context, element, text);
		}

		return { "done": true };
	}

	for (const combo of call === "type" ? [...text] : [text]) {
		const names = combo === "+" || call !== "press" ? [combo] : combo.replace(/\+\+$/u, "+Equal").split("+");
		const own = names.slice(0, -1).map(modifierOf);
		const held = [...holding];
		const key = keyNamed(names.at(-1) ?? "", [...held, ...own].includes("Shift"));
		const unknown = own.find((name) => !(name in MODIFIERS)) ?? (key === undefined ? names.at(-1) : undefined);

		if (key === undefined || unknown !== undefined) {
			return { "error": `Unknown key: "${String(unknown)}"` };
		}

		if (call === "up") {
			keyUp(document, key, held);

			continue;
		}

		for (const name of own) {
			held.push(name);
			keyDown(top, document, keyNamed(name, false)!, held);
		}

		keyDown(top, document, key, held, repeat);

		if (call !== "down") {
			keyUp(document, key, held);

			for (const name of own.toReversed()) {
				held.splice(held.lastIndexOf(name), 1);
				keyUp(document, keyNamed(name, false)!, held);
			}
		}
	}

	return { "done": true };
}

// What has the focus, into the frame it's in.
function focused(document: Document): Element {
	const active = innermost(document.activeElement);
	const inside = active?.tagName === "IFRAME" ? (active as HTMLIFrameElement).contentDocument : null;

	return inside === null ? active ?? document.body : focused(inside);
}

const POINTER_ACTIONS = new Set<Action>(["click", "dblclick", "hover", "check", "uncheck"]);
const MANY = new Set<Action>(["count", "allTextContents", "allInnerTexts", "evaluateAll", "waitFor"]);

const ofMany = ({ expression }: Asked): boolean => expression === "to.have.count" || expression.endsWith(".array");
/** What holds of an element that isn't there. */
const OF_NONE: Record<string, boolean> = { "to.be.hidden": true, "to.be.detached": true, "to.be.visible": false, "to.be.attached": false, "to.be.in.viewport": false };

// An assertion's answer from what's found, as Playwright's frame has it of its page script.
async function assertion(found: Element[], asked: Asked): Promise<Found> {
	const resolved = `locator resolved to ${ofMany(asked) ? `${String(found.length)} element${found.length === 1 ? "" : "s"}` : describe(found[0])}`;

	if (found.length === 0) {
		return asked.expression === "to.have.count"
			? { "matches": asked["expectedNumber"] === 0, "received": { "value": 0 }, "resolved": resolved }
			: { "matches": (asked.expectedText?.length ?? 0) === 0, "received": { "value": [] }, "resolved": resolved };
	}

	try {
		return { ...await injected(found[0].ownerDocument).expect(found[0], asked, found, true), "resolved": resolved };
	} catch (error) {
		return { "refused": (error as Error).message };
	}
}

const keeping = new WeakSet<Document>();
/** A blur this frame is told after all, because focus stayed in it. */
const toldAfterAll = new WeakSet<Event>();

/** A page keeps its focus when another page takes it, as Playwright's does (it emulates focus for each): here pages are frames
 *  of one window, and only one frame can really have it, so without this a second test's click closes the first's command
 *  palette. A frame losing focus to another blurs its element just as focus moving within it does, and only then its window,
 *  so a blur is held to the end of the task: if the frame no longer has focus it's dropped, and the frame goes on saying it
 *  has focus and what its active element was. Otherwise it's told, a moment late.
 *
 *  And a window nobody is in, as a background tab's, moves focus without an event, where Playwright's page is sent them:
 *  what the browser leaves unsent there is sent here. */
function keepFocus(document: Document): void {
	const view = document.defaultView as (Window & typeof globalThis) | null;

	if (view === null || keeping.has(document)) {
		return;
	}

	keeping.add(document);

	const reallyHasFocus = view.Document.prototype.hasFocus.bind(document);
	const descriptor = Object.getOwnPropertyDescriptor(view.Document.prototype, "activeElement")
		?? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(view.Document.prototype) as object, "activeElement");
	const really = (): Element | null => (descriptor?.get?.call(document) as Element | null | undefined) ?? null;
	let kept: Element | null = null;
	// (the body is what a document that lost its focus says. Anything else is newer than what it kept: a dialog opening
	// moves focus with no call to hear, and no event in a window nobody is in)
	const isNowhere = (element: Element | null): boolean => element === null || element === document.body;
	const active = (): Element | null => (!reallyHasFocus() && isNowhere(really()) && kept?.isConnected === true ? kept : really());

	document.hasFocus = () => true;
	Object.defineProperty(document, "activeElement", { "configurable": true, "get": active });
	/** Whether what it kept was blurred, and it wasn't told: coming back to something else, it's told then. */
	let owed = false;

	view.addEventListener("focusin", (event) => {
		if (owed && kept !== null && kept !== event.target) {
			for (const [type, bubbles] of [["blur", false], ["focusout", true]] as const) {
				const late = new view.FocusEvent(type, { "relatedTarget": event.target as Element, "bubbles": bubbles, "composed": true });

				toldAfterAll.add(late);
				kept.dispatchEvent(late);
			}
		}

		owed = false;
		kept = event.target as Element;
	}, true);

	const hold = (event: Event): void => {
		if (event.target === view) {
			event.stopImmediatePropagation();

			return;
		}

		// (told now, as it happens: what's already told, and focus moving within this document — its relatedTarget is
		// where to. Only a blur to nowhere here, the frame losing the focus, waits to see who took it.)
		if (toldAfterAll.has(event) || (event as FocusEvent).relatedTarget !== null) {
			return;
		}

		event.stopImmediatePropagation();

		const { "target": target, "type": type } = event;
		const { relatedTarget, bubbles, composed } = event as FocusEvent;

		queueMicrotask(() => {
			if (!reallyHasFocus()) {
				owed = true;

				return;
			}

			kept = really();

			const again = new view.FocusEvent(type, { "relatedTarget": relatedTarget, "bubbles": bubbles, "composed": composed });

			toldAfterAll.add(again);
			target?.dispatchEvent(again);
		});
	};

	view.addEventListener("blur", hold, true);
	view.addEventListener("focusout", hold, true);

	const send = (target: Element, types: string[], relatedTarget: Element | null): void => {
		for (const type of types) {
			const event = new view.FocusEvent(type, { "relatedTarget": relatedTarget, "bubbles": type === "focusin" || type === "focusout", "composed": true });

			toldAfterAll.add(event);
			target.dispatchEvent(event);
		}
	};

	const focusing = (focus: HTMLElement["focus"]): HTMLElement["focus"] => function(this: HTMLElement, options) {
		const before = innermost(active());

		focus.call(this, options);

		const after = innermost(really());

		if (reallyHasFocus() || after === null || isNowhere(after) || after === before) {
			return;
		}

		const from = isNowhere(before) ? null : before;

		owed = false;

		if (from !== null) {
			send(from, ["blur", "focusout"], after);
		}

		// (unless hearing that moved it again, which has been sent)
		if (innermost(really()) === after) {
			send(after, ["focus", "focusin"], from);
		}
	};

	const blurring = (blur: HTMLElement["blur"]): HTMLElement["blur"] => function(this: HTMLElement) {
		const before = innermost(active());

		blur.call(this);

		if (!reallyHasFocus() && before === this) {
			owed = false;
			kept = null;
			send(this, ["blur", "focusout"], null);
		}
	};

	for (const prototype of [view.HTMLElement.prototype, view.SVGElement.prototype]) {
		prototype.focus = focusing(prototype.focus);
		prototype.blur = blurring(prototype.blur);
	}
}

/** What has the focus in `element`'s shadow roots, or itself. */
function innermost(element: Element | null): Element | null {
	const inner = element?.shadowRoot?.activeElement ?? null;

	return inner === null ? element : innermost(inner);
}

/** What `source`, a function, returns of `given` in `view`, its own window. */
function called(view: Window, source: unknown, ...given: unknown[]): unknown {
	return (view as Window & { "eval": (code: string) => (...args: unknown[]) => unknown }).eval(`(${String(source)})`)(...given);
}

/** Answer `op` once in `document` (see the header). */
export function run(document: Document, op: Op): Outcome {
	keepFocus(document);

	if (op.action === "mouse") {
		return mouse(document, op.args?.[0] as MouseMove);
	}

	if (op.action === "keyboard") {
		return keyboard(document, document, op.args as Parameters<typeof keyboard>[2]);
	}

	const found = resolve(document, op.steps);
	const args = op.args ?? [];

	if (op.action === "expect") {
		const asked = args[0] as Asked;

		if (ofMany(asked) || found.length === 1) {
			// (a page's own snapshot is its body's)
			return { "done": true, "value": assertion(op.steps.length === 0 && asked.expression === "to.match.aria" ? [document.body] : found, asked) };
		}

		if (found.length === 0) {
			return { "done": true, "value": { "matches": OF_NONE[asked.expression] ?? asked.isNot } satisfies Found };
		}
	}

	if (MANY.has(op.action)) {
		switch (op.action) {
			case "count": return { "done": true, "value": found.length };
			case "allTextContents": return { "done": true, "value": found.map((element) => element.textContent ?? "") };
			case "allInnerTexts": return { "done": true, "value": found.map((element) => (element as HTMLElement).innerText ?? "") };
			case "evaluateAll": return { "done": true, "value": called(found.length === 0 ? document.defaultView : windowOf(found[0]), args[0], found, args[1]) };
			default: {
				// waitFor({ state }): attached, detached, visible (the default) or hidden
				const state = (args[0] as { "state"?: string } | undefined)?.state ?? "visible";
				const ok = state === "attached" ? found.length > 0 : state === "detached" ? found.length === 0 : state === "visible" ? found.some(isVisible) : !found.some(isVisible);

				return ok ? { "done": true } : { "done": false, "why": `waiting for it to be ${state}` };
			}
		}
	}

	// (one element for everything else — Playwright's strictness; `isVisible` and its kin answer for none too)
	if (found.length > 1) {
		const script = injected(found[0].ownerDocument);

		return { "error": script.strictModeViolationError(script.parseSelector(selectorOf(op.steps.slice(op.steps.findLastIndex((step) => step.kind === "frame") + 1))), found).message };
	}

	const element = found[0];

	if (element === undefined) {
		if (op.action === "isVisible" || op.action === "isChecked" || op.action === "isEditable" || op.action === "isEnabled") {
			return op.action === "isVisible" ? { "done": true, "value": false } : { "done": false, "why": "no element matches" };
		}

		if (op.action === "isHidden") {
			return { "done": true, "value": true };
		}

		return { "done": false, "why": "no element matches" };
	}

	switch (op.action) {
		case "textContent": return { "done": true, "value": element.textContent };
		case "innerText": return { "done": true, "value": (element as HTMLElement).innerText };
		case "innerHTML": return { "done": true, "value": element.innerHTML };
		case "ariaSnapshot": return { "done": true, "value": injected(element.ownerDocument).ariaSnapshot(element, { "mode": "default" }) };
		case "getAttribute": return { "done": true, "value": element.getAttribute(String(args[0])) };
		case "evaluate": return { "done": true, "value": called(windowOf(element), args[0], element, args[1]) };
		case "boundingBox": {
			if (!isVisible(element)) {
				return { "done": true, "value": null };
			}

			const { x, y, width, height } = element.getBoundingClientRect();
			const at = { "x": x, "y": y };

			// (where it is on the page, through every frame it's in, as the mouse is told where to go)
			for (let within = element; within.ownerDocument !== document;) {
				within = windowOf(within).frameElement;

				const { "x": left, "y": top } = pointIn(within, 0, 0);

				at.x -= left;
				at.y -= top;
			}

			return { "done": true, "value": { ...at, "width": width, "height": height } };
		}
		case "inputValue": {
			if (!["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName)) {
				return { "error": `${describe(element)} isn't an <input>, <textarea> or <select>` };
			}

			return { "done": true, "value": (element as HTMLInputElement).value };
		}
		case "isVisible": return { "done": true, "value": isVisible(element) };
		case "isHidden": return { "done": true, "value": !isVisible(element) };
		case "isEnabled": return { "done": true, "value": !isDisabled(element) };
		case "isDisabled": return { "done": true, "value": isDisabled(element) };
		case "isEditable": return { "done": true, "value": isEditable(element) };
		case "isChecked": {
			const checked = checkedOf(element);

			return checked === undefined ? { "error": `${describe(element)} isn't a checkbox or radio` } : { "done": true, "value": checked };
		}
		default: break;
	}

	if (POINTER_ACTIONS.has(op.action) && op.force !== true) {
		const why = notActionable(element, op.action !== "hover", (args[0] as ClickOptions | undefined)?.position);

		if (why !== undefined) {
			return { "done": false, "why": why };
		}
	}

	switch (op.action) {
		case "click": pointAt(element, { "clickCount": 1, ...args[0] as ClickOptions }); return { "done": true };
		case "dblclick": pointAt(element, { ...args[0] as ClickOptions, "clickCount": 2 }); return { "done": true };
		case "hover": pointAt(element, args[0] as ClickOptions); return { "done": true };
		case "check":
		case "uncheck": {
			const want = op.action === "check";
			const before = checkedOf(element);

			if (before === undefined) {
				return { "error": `${describe(element)} isn't a checkbox or radio` };
			}

			if (before !== want) {
				pointAt(element, { "clickCount": 1 });
			}

			return checkedOf(element) === want ? { "done": true } : { "error": `clicking ${describe(element)} didn't ${op.action} it` };
		}
		case "focus": (element as HTMLElement).focus(); return { "done": true };
		case "blur": (element as HTMLElement).blur(); return { "done": true };
		case "scrollIntoViewIfNeeded": element.scrollIntoView({ "block": "center", "inline": "center" }); return { "done": true };
		case "dispatchEvent": {
			injected(element.ownerDocument).dispatchEvent(element, String(args[0]), args[1] as object ?? {});

			return { "done": true };
		}
		case "fill":
		case "clear": {
			const value = op.action === "clear" ? "" : String(args[0]);

			if (op.force !== true && (!isVisible(element) || !isEditable(element))) {
				return { "done": false, "why": `${describe(element)} isn't ${isVisible(element) ? "editable" : "visible"}` };
			}

			const script = injected(element.ownerDocument);

			// (what's typed into, Playwright's script selects the text of, for the keyboard to type over)
			if (script.fill(element, value) === "needsinput") {
				const field = script.retarget(element, "follow-label") as HTMLElement;

				if (field.tagName === "INPUT" || field.tagName === "TEXTAREA") {
					setValue(field as HTMLInputElement, value);
				} else {
					field.textContent = value;
					field.dispatchEvent(new (windowOf(field).InputEvent)("input", { "bubbles": true, "composed": true, "inputType": "insertText", "data": value }));
				}
			}

			return { "done": true };
		}
		case "press":
		case "pressSequentially": {
			(element as HTMLElement).focus();

			return keyboard(document, element.ownerDocument, [op.action === "press" ? "press" : "type", String(args[0]), args[1] as string[]]);
		}
		case "selectOption": {
			if (op.force !== true && (!isVisible(element) || isDisabled(element))) {
				return { "done": false, "why": `${describe(element)} isn't ${isVisible(element) ? "enabled" : "visible"}` };
			}

			const chosen = injected(element.ownerDocument).selectOptions(element, [args[0]].flat().map((option) => (typeof option === "string" ? { "valueOrLabel": option } : option)));

			return typeof chosen === "string" ? { "done": false, "why": `${describe(element)} ${chosen === "error:optionnotenabled" ? "has that option disabled" : `has no option ${JSON.stringify(args[0])}`}` } : { "done": true, "value": chosen };
		}
		default: return { "error": `no action ${op.action}` };
	}
}
