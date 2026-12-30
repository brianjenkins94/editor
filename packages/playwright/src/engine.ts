// The DOM side of the editor's Playwright, run where the page's DOM is (the shell, in a preview's frame), never through a
// protocol. What a locator finds, an element's state, name, text and snapshot, and whether something covers it are
// Playwright's own page script's to say (page-script.ts); the mouse, keys and focus are made here, as Chromium makes them.
//
// `run(document, op)` answers an op once: done (with its value), not yet (why: the caller waits and asks again, as
// Playwright's auto-waiting does) or an error that waiting won't fix. Everything an op carries is plain data, so it
// crosses realms and the hub: a RegExp as its source and flags.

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
	| "count" | "allTextContents" | "allInnerTexts" | "allTexts"
	| "text" | "textContent" | "innerText" | "innerHTML" | "inputValue" | "getAttribute" | "boundingBox" | "css"
	| "isVisible" | "isHidden" | "isEnabled" | "isDisabled" | "isChecked" | "isEditable" | "isFocused"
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
	"utils": {
		"elementText": (cache: Map<Element, unknown>, element: Element) => { "full": string };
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
		known.set(document, script);
	}

	return script;
}

const elementText = (element: Element): string => injected(element.ownerDocument).utils.elementText(new Map(), element).full;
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

/** Why `element` can't take a pointer action now, or undefined when it can: it isn't visible, it's disabled, or
 *  something else is on top of its middle. Scrolled into view first. */
function notActionable(element: Element, needsEnabled: boolean): string | undefined {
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

	const { left, top, width, height } = element.getBoundingClientRect();

	// (nothing's there for a pointer to hit, as below a page that doesn't scroll)
	if (left + width / 2 < 0 || top + height / 2 < 0 || left + width / 2 > view.innerWidth || top + height / 2 > view.innerHeight) {
		return `${describe(element)} is outside of the viewport`;
	}

	const coveredBy = (): string | undefined => {
		const box = element.getBoundingClientRect();
		const script = injected(element.ownerDocument);
		const hit = script.expectHitTarget({ "x": box.left + box.width / 2, "y": box.top + box.height / 2 }, script.retarget(element, "button-link") as Element);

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

/** What's at `element`'s middle, as a pointer there hits it: into shadow roots, for what's really there. */
function hitAt(element: Element): Element | null {
	const box = element.getBoundingClientRect();

	return hitAtPoint(element.ownerDocument, box.left + box.width / 2, box.top + box.height / 2);
}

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

/** Whether `found` is `element` or in it — through the slot it's assigned to, as the browser draws it and Playwright goes:
 *  an icon slotted into a shadow root's button is in that button. */
function isIn(found: Element, element: Element): boolean {
	for (let at: Element | null = found; at !== null; at = at.assignedSlot ?? composedParent(at)) {
		if (at === element) {
			return true;
		}
	}

	return false;
}

/** What takes the focus as a pointer goes down on what's in it. */
const FOCUSABLE = "[tabindex], a[href], button, input, select, textarea, [contenteditable='true']";

/** A pointer's events at `element`'s middle, on what's there as a mouse's are: what's under the pointer, when it's in
 *  `element` (a checkbox's drawn box in its label, which the browser's own activation then passes to the input), else
 *  `element`. */
function pointer(element: Element, types: string[], detail = 1): void {
	const view = windowOf(element);
	const box = element.getBoundingClientRect();
	const init = { "bubbles": true, "cancelable": true, "composed": true, "clientX": box.left + box.width / 2, "clientY": box.top + box.height / 2, "button": 0, "detail": detail, "view": view };
	const hit = hitAt(element);
	const target = hit !== null && isIn(hit, element) ? hit : element;

	for (const type of types) {
		const event = type.startsWith("pointer") ? new view.PointerEvent(type, { ...init, "pointerType": "mouse", "isPrimary": true }) : new view.MouseEvent(type, init);

		target.dispatchEvent(event);

		if (type === "mousedown" && (element as HTMLElement).focus !== undefined) {
			((target.closest(FOCUSABLE) ?? element.closest(FOCUSABLE)) as HTMLElement | null)?.focus();
		}
	}
}

export type MouseButton = "left" | "middle" | "right";
/** What a mouse does at a point: the button it's about, which are held, and which click of a run of them it is. */
export interface MouseMove { "type": "move" | "down" | "up" | "wheel"; "x": number; "y": number; "button"?: MouseButton; "held"?: MouseButton[]; "count"?: number; "deltaX"?: number; "deltaY"?: number }

const BUTTONS: Record<MouseButton, { "button": number; "mask": number }> = { "left": { "button": 0, "mask": 1 }, "middle": { "button": 1, "mask": 4 }, "right": { "button": 2, "mask": 2 } };
// (Windows opens a context menu as the button is let go, others as it goes down)
const menuOnUp = (): boolean => /Win/u.test(globalThis.navigator?.platform ?? "");

// Where each document's mouse is, and what it went down on.
const mice = new WeakMap<Document, { "over": Element | null; "pressed": Element | null }>();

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

type Send = (to: EventTarget, name: string, more?: MouseEventInit) => boolean;

// What sends `document`'s elements a mouse's events as `move` has it, a pointer's too.
function sender(document: Document, { type, x, y, "button": named = "left", held = [] }: MouseMove): Send {
	const view = document.defaultView as Window & typeof globalThis;
	const button = type === "move" ? 0 : BUTTONS[named].button;
	const buttons = held.reduce((mask, each) => mask | BUTTONS[each].mask, 0);

	return (to, name, more = {}) => {
		const init = { "bubbles": true, "cancelable": true, "composed": true, "clientX": x, "clientY": y, "button": button, "buttons": buttons, "view": view, ...more };

		return to.dispatchEvent(name.startsWith("pointer")
			? new view.PointerEvent(name, { ...init, "button": name === "pointerdown" || name === "pointerup" ? button : -1, "detail": 0, "pointerId": 1, "pointerType": "mouse", "isPrimary": true })
			: new view.MouseEvent(name, init));
	};
}

// The mouse gone from what it was over in `document` to `target`, or out of the document.
function mouseOver(document: Document, target: Element | null, move: MouseMove): void {
	const at = mice.get(document) ?? { "over": null, "pressed": null };
	// (a page written over keeps its document, not what the mouse was over)
	const from = at.over?.isConnected === true ? at.over : null;

	mice.set(document, at);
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

// The mouse moved to a point, a button of its put down or let go there, or its wheel turned, with the events a real one
// sends what's under it, into the frame that's there.
function mouse(document: Document, move: MouseMove): Outcome {
	const { type, x, y, "button": named = "left", count = 1, deltaX = 0, deltaY = 0 } = move;
	const view = document.defaultView as Window & typeof globalThis;
	const target = hitAtPoint(document, x, y) ?? document.documentElement;
	const send = sender(document, move);

	if (type === "move") {
		mouseOver(document, target, move);
	}

	if (target.tagName === "IFRAME") {
		const inside = frameIn(target);

		return inside === null ? { "error": "The mouse can't go into a frame from another site." } : mouse(inside, { ...move, ...pointIn(target, x, y) });
	}

	const at = mice.get(document) ?? { "over": null, "pressed": null };

	mice.set(document, at);

	if (type === "move") {
		send(target, "pointermove");
		send(target, "mousemove");
	} else if (type === "wheel") {
		const event = new view.WheelEvent("wheel", { "bubbles": true, "cancelable": true, "composed": true, "clientX": x, "clientY": y, "view": view, "deltaX": deltaX, "deltaY": deltaY });

		if (target.dispatchEvent(event)) {
			scrolledFrom(target, deltaX, deltaY)?.scrollBy({ "left": deltaX, "top": deltaY, "behavior": "instant" });
		}
	} else if (type === "down") {
		at.pressed = target;
		send(target, "pointerdown");

		if (send(target, "mousedown", { "detail": count })) {
			const takes = target.closest(FOCUSABLE) as HTMLElement | null;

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

		at.pressed = null;

		if (clicked !== undefined) {
			send(clicked, named === "left" ? "click" : "auxclick", { "detail": count });

			if (named === "left" && count === 2) {
				send(clicked, "dblclick", { "detail": count });
			}
		}

		if (named === "right" && menuOnUp()) {
			send(target, "contextmenu");
		}
	}

	return { "done": true };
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

// Text typed over what's selected in a field.
function insertText(field: HTMLInputElement | HTMLTextAreaElement, text: string): void {
	const start = field.selectionStart ?? field.value.length;
	const end = field.selectionEnd ?? field.value.length;

	setValue(field, field.value.slice(0, start) + text + field.value.slice(end));

	// (an email or number field has no selection to set: it goes on from the end of its value)
	if (field.selectionStart !== null) {
		field.setSelectionRange(start + text.length, start + text.length);
	}
}

/** A key as Playwright names it (`Enter`, `a`, `Control+a`, `Shift+Tab`): the key, and its modifiers. */
/** What's used of an EditContext (not in TypeScript's DOM yet). */
interface TextContext extends EventTarget { "selectionStart": number; "selectionEnd": number; "updateText": (start: number, end: number, text: string) => void; "updateSelection": (start: number, end: number) => void }

/** Whether `ControlOrMeta` means Meta here, as Playwright's. */
const onMac = (): boolean => /Mac/u.test(globalThis.navigator?.platform ?? "");

function parseKey(combo: string): { "key": string; "ctrlKey": boolean; "shiftKey": boolean; "altKey": boolean; "metaKey": boolean } {
	const parts = combo === "+" ? ["+"] : combo.split("+");
	const last = parts.at(-1) ?? "";
	const key = last === "Space" ? " " : last;
	const has = (name: string): boolean => parts.slice(0, -1).includes(name);

	return { "key": key, "ctrlKey": has("Control") || (has("ControlOrMeta") && !onMac()), "shiftKey": has("Shift"), "altKey": has("Alt"), "metaKey": has("Meta") || (has("ControlOrMeta") && onMac()) };
}

/** What a real key sends for what it types, on a US keyboard as Playwright's: each pair the key's two characters, its `code`
 *  and its legacy `keyCode`. Not the character's own code: 46, `.`'s, is Delete's keyCode, and 34, `"`'s, PageDown's. */
const PAIRS: [string, string, number][] = [
	["1!", "Digit1", 49], ["2@", "Digit2", 50], ["3#", "Digit3", 51], ["4$", "Digit4", 52], ["5%", "Digit5", 53],
	["6^", "Digit6", 54], ["7&", "Digit7", 55], ["8*", "Digit8", 56], ["9(", "Digit9", 57], ["0)", "Digit0", 48],
	[";:", "Semicolon", 186], ["=+", "Equal", 187], [",<", "Comma", 188], ["-_", "Minus", 189], [".>", "Period", 190], ["/?", "Slash", 191],
	["`~", "Backquote", 192], ["[{", "BracketLeft", 219], ["\\|", "Backslash", 220], ["]}", "BracketRight", 221], ["'\"", "Quote", 222], [" ", "Space", 32]
];
// (F1 to F12 are 112 to 123)
const NAMED: Record<string, number> = { "Enter": 13, "Tab": 9, "Escape": 27, "Backspace": 8, "PageUp": 33, "PageDown": 34, "End": 35, "Home": 36, "ArrowLeft": 37, "ArrowUp": 38, "ArrowRight": 39, "ArrowDown": 40, "Insert": 45, "Delete": 46, ...Object.fromEntries(Array.from({ "length": 12 }, (_, index) => [`F${String(index + 1)}`, 112 + index])) };

/** The `code` and legacy `keyCode` of `key`, as the key that sends it has them. */
function keyCodes(key: string): { "code": string; "keyCode": number } {
	if (key.length !== 1) {
		return { "code": key, "keyCode": NAMED[key] ?? 0 };
	}

	const pair = PAIRS.find(([characters]) => characters.includes(key));

	return pair === undefined ? { "code": `Key${key.toUpperCase()}`, "keyCode": key.toUpperCase().codePointAt(0)! } : { "code": pair[1], "keyCode": pair[2] };
}

// The inputs a key doesn't type into.
const CLICKED = new Set(["button", "checkbox", "color", "file", "image", "radio", "range", "reset", "submit"]);

/** Press one key on `element` (focused): keydown, the key's effect unless prevented — a character typed, Backspace,
 *  Enter submitting a field's form or breaking a textarea's line, select-all — then keyup. */
function pressKey(element: Element, combo: string): void {
	const view = windowOf(element);
	// (a line's end is typed with Enter, as Playwright's keyboard has it)
	const parsed = parseKey(combo === "\n" || combo === "\r" ? "Enter" : combo);
	// (and the legacy codes a real key sends, which plenty still read: xterm, Monaco)
	const { code, keyCode } = keyCodes(parsed.key);
	const init = { ...parsed, "bubbles": true, "cancelable": true, "composed": true, "code": code, "keyCode": keyCode, "which": keyCode, "view": view };
	const field = element.tagName === "TEXTAREA" || (element.tagName === "INPUT" && !CLICKED.has((element as HTMLInputElement).type)) ? element as HTMLInputElement | HTMLTextAreaElement : undefined;
	const proceed = element.dispatchEvent(new view.KeyboardEvent("keydown", init));
	const modified = parsed.ctrlKey || parsed.metaKey || parsed.altKey;
	// An EditContext's element (Monaco's) takes its text from the browser, not from key events: what the browser does for a
	// real key, it updates the context's text and tells it.
	const context = (element as HTMLElement & { "editContext"?: TextContext | null }).editContext;

	const announced = (inputType: string, data: string | null) => element.dispatchEvent(new view.InputEvent("beforeinput", { "bubbles": true, "cancelable": true, "composed": true, "inputType": inputType, "data": data }));

	if (proceed && context !== undefined && context !== null && parsed.key.length === 1 && !modified && announced("insertText", parsed.key)) {
		const start = context.selectionStart;
		const end = context.selectionEnd;
		const after = start + parsed.key.length;

		context.updateText(start, end, parsed.key);
		context.updateSelection(after, after);
		context.dispatchEvent(new (view as unknown as { "TextUpdateEvent": new (type: string, init: Record<string, unknown>) => Event }).TextUpdateEvent("textupdate", { "text": parsed.key, "updateRangeStart": start, "updateRangeEnd": end, "selectionStart": after, "selectionEnd": after }));
	} else if (proceed && context !== undefined && context !== null && parsed.key === "Enter" && !modified) {
		announced("insertParagraph", null);
	}

	if (proceed && field !== undefined) {
		const start = field.selectionStart ?? field.value.length;
		const end = field.selectionEnd ?? field.value.length;
		// (an email or number field has no selection to set: it goes on from the end of its value)
		const select = (at: number): void => {
			if (field.selectionStart !== null) {
				field.setSelectionRange(at, at);
			}
		};

		if (parsed.key.length === 1 && !modified) {
			if (element.dispatchEvent(new view.KeyboardEvent("keypress", { ...init, "keyCode": parsed.key.codePointAt(0)!, "charCode": parsed.key.codePointAt(0)!, "which": parsed.key.codePointAt(0)! }))) {
				insertText(field, parsed.key);
			}
		} else if (parsed.key === "Backspace") {
			const from = start === end ? Math.max(0, start - 1) : start;

			setValue(field, field.value.slice(0, from) + field.value.slice(end));
			select(from);
		} else if (parsed.key === "Enter") {
			if (field.tagName === "TEXTAREA") {
				setValue(field, field.value.slice(0, start) + "\n" + field.value.slice(end));
			} else {
				field.form?.requestSubmit();
			}
		} else if (parsed.key.toLowerCase() === "a" && (parsed.ctrlKey || parsed.metaKey)) {
			field.select();
		}
	} else if (proceed && parsed.key === "Enter" && ["BUTTON", "A"].includes(element.tagName)) {
		(element as HTMLElement).click();
	}

	// (a button is clicked as Space is let go)
	if (element.dispatchEvent(new view.KeyboardEvent("keyup", init)) && proceed && parsed.key === " " && (element.tagName === "BUTTON" || (element.tagName === "INPUT" && CLICKED.has((element as HTMLInputElement).type)))) {
		(element as HTMLElement).click();
	}
}

// The keys held for `combo`, each with what a real one sends.
const HELD = [["ctrlKey", "Control", 17], ["shiftKey", "Shift", 16], ["altKey", "Alt", 18], ["metaKey", "Meta", 91]] as const;

// One key, its modifiers put down before it and let go after, as a keyboard sends them.
function press(element: Element, combo: string): void {
	const view = windowOf(element);
	const parsed = parseKey(combo === "\n" || combo === "\r" ? "Enter" : combo);
	const held = HELD.filter(([flag]) => parsed[flag]);
	const send = (type: string, [, key, keyCode]: typeof HELD[number], down: readonly (typeof HELD[number])[]): void => {
		const to = innermost(element.ownerDocument.activeElement) ?? element;

		to.dispatchEvent(new view.KeyboardEvent(type, { "bubbles": true, "cancelable": true, "composed": true, "view": view, "key": key, "code": `${key}Left`, "keyCode": keyCode, "which": keyCode, "location": 1, ...Object.fromEntries(down.map(([flag]) => [flag, true])) }));
	};

	for (const [index, each] of held.entries()) {
		send("keydown", each, held.slice(0, index + 1));
	}

	pressKey(element, combo);

	for (const [index, each] of [...held.entries()].reverse()) {
		send("keyup", each, held.slice(0, index));
	}
}

// What has the focus, into the frame it's in.
function focused(document: Document): Element {
	const active = innermost(document.activeElement);
	const inside = active?.tagName === "IFRAME" ? (active as HTMLIFrameElement).contentDocument : null;

	return inside === null ? active ?? document.body : focused(inside);
}

const POINTER_ACTIONS = new Set<Action>(["click", "dblclick", "hover", "check", "uncheck"]);
const MANY = new Set<Action>(["count", "allTextContents", "allInnerTexts", "allTexts", "waitFor"]);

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

/** Answer `op` once in `document` (see the header). */
export function run(document: Document, op: Op): Outcome {
	keepFocus(document);

	if (op.action === "mouse") {
		return mouse(document, op.args?.[0] as MouseMove);
	}

	if (op.action === "keyboard") {
		const [call, text] = op.args as [string, string];

		if (call === "insertText") {
			const element = focused(document);

			if (element.tagName === "INPUT" || element.tagName === "TEXTAREA") {
				insertText(element as HTMLInputElement, text);
			} else {
				element.ownerDocument.execCommand("insertText", false, text);
			}
		} else {
			for (const key of call === "press" ? [text] : [...text]) {
				press(focused(document), key);
			}
		}

		return { "done": true };
	}

	const found = resolve(document, op.steps);
	const args = op.args ?? [];

	if (MANY.has(op.action)) {
		switch (op.action) {
			case "count": return { "done": true, "value": found.length };
			case "allTextContents": return { "done": true, "value": found.map((element) => element.textContent ?? "") };
			case "allTexts": return { "done": true, "value": found.map(elementText) };
			case "allInnerTexts": return { "done": true, "value": found.map((element) => (element as HTMLElement).innerText ?? "") };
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
		if (op.action === "isVisible" || op.action === "isChecked" || op.action === "isEditable" || op.action === "isEnabled" || op.action === "isFocused") {
			return op.action === "isVisible" ? { "done": true, "value": false } : { "done": false, "why": "no element matches" };
		}

		if (op.action === "isHidden") {
			return { "done": true, "value": true };
		}

		return { "done": false, "why": "no element matches" };
	}

	switch (op.action) {
		// (as toHaveText reads it: open shadow roots' text too, unlike textContent)
		case "text": return { "done": true, "value": elementText(element) };
		case "textContent": return { "done": true, "value": element.textContent };
		case "innerText": return { "done": true, "value": (element as HTMLElement).innerText };
		case "innerHTML": return { "done": true, "value": element.innerHTML };
		case "ariaSnapshot": return { "done": true, "value": injected(element.ownerDocument).ariaSnapshot(element, { "mode": "default" }) };
		case "getAttribute": return { "done": true, "value": element.getAttribute(String(args[0])) };
		// (a property's computed value, as toHaveCSS reads it: a custom property's too)
		case "css": return { "done": true, "value": windowOf(element).getComputedStyle(element).getPropertyValue(String(args[0])).trim() };
		// (in its own window, its source a function of the element and what it's given)
		case "evaluate": return { "done": true, "value": (windowOf(element) as Window & { "eval": (code: string) => (element: Element, arg: unknown) => unknown }).eval(`(${String(args[0])})`)(element, args[1]) };
		case "boundingBox": {
			if (!isVisible(element)) {
				return { "done": true, "value": null };
			}

			const box = element.getBoundingClientRect();

			return { "done": true, "value": { "x": box.x, "y": box.y, "width": box.width, "height": box.height } };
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
		case "isFocused": return { "done": true, "value": element.ownerDocument.activeElement === element };
		case "isChecked": {
			const checked = checkedOf(element);

			return checked === undefined ? { "error": `${describe(element)} isn't a checkbox or radio` } : { "done": true, "value": checked };
		}
		default: break;
	}

	if (POINTER_ACTIONS.has(op.action) && op.force !== true) {
		const why = notActionable(element, op.action !== "hover");

		if (why !== undefined) {
			return { "done": false, "why": why };
		}
	}

	switch (op.action) {
		case "click": pointer(element, ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]); return { "done": true };
		case "dblclick": {
			pointer(element, ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]);
			pointer(element, ["pointerdown", "mousedown", "pointerup", "mouseup", "click"], 2);
			pointer(element, ["dblclick"], 2);

			return { "done": true };
		}
		case "hover": pointer(element, ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointermove", "mousemove"]); return { "done": true };
		case "check":
		case "uncheck": {
			const want = op.action === "check";
			const before = checkedOf(element);

			if (before === undefined) {
				return { "error": `${describe(element)} isn't a checkbox or radio` };
			}

			if (before !== want) {
				pointer(element, ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]);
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

			for (const key of op.action === "press" ? [String(args[0])] : [...String(args[0])]) {
				press(element, key);
			}

			return { "done": true };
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
