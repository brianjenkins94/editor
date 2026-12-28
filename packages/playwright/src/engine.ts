/**
 * The DOM side of the editor's Playwright: a locator's steps resolved against a document, the state of what they find,
 * and the actions done to it — run where the DOM is (the shell, in a preview's frame), never through a protocol. Its
 * target is Playwright's documented behaviour: text matched as a substring, case-insensitively and with whitespace
 * collapsed unless `exact`; elements hidden from assistive technology left out of role queries; one element for an
 * action (strict); an action waiting until its element can take it (attached, visible, enabled, not covered).
 *
 * `run(document, op)` answers an op once: done (with its value), not yet (why — the caller waits and asks again, as
 * Playwright's auto-waiting does) or an error that waiting won't fix. Everything an op carries is plain data, so it
 * crosses realms and the hub: a RegExp as its source and flags.
 */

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
	| "check" | "uncheck" | "selectOption" | "dispatchEvent" | "scrollIntoViewIfNeeded" | "waitFor" | "evaluate" | "ariaSnapshot";

/** An op's answer: its value; not yet, and why; or an error waiting won't fix. */
export type Outcome = { "done": true; "value"?: unknown } | { "done": false; "why": string } | { "error": string };

const NOT_TEXT = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD"]);

// ── matching text ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Whitespace collapsed to single spaces, and trimmed — as Playwright compares text. */
function normalized(text: string): string {
	return text.replaceAll(/\s+/gu, " ").trim();
}

/** Whether `text` matches: a RegExp tests it; a string is contained in it, case-insensitively, or with `exact`, is it. */
function matches(text: string, match: TextMatch, exact = false): boolean {
	const value = normalized(text);

	if (typeof match !== "string") {
		return new RegExp(match.source, match.flags.replace("g", "")).test(value);
	}

	return exact ? value === normalized(match) : value.toLowerCase().includes(normalized(match).toLowerCase());
}

/** An element's text as Playwright reads it for text matching: its descendants' text, a button-like input's value,
 *  scripts and styles left out. */
function elementText(element: Element): string {
	if (element.tagName === "INPUT" && ["button", "submit", "reset"].includes((element as HTMLInputElement).type)) {
		return (element as HTMLInputElement).value;
	}

	let text = "";

	for (const child of element.childNodes) {
		if (child.nodeType === 3) {
			text += child.nodeValue ?? "";
		} else if (child.nodeType === 1 && !NOT_TEXT.has((child as Element).tagName)) {
			text += elementText(child as Element);
		}
	}

	// (an open shadow root's too, as Playwright reads it)
	for (const child of element.shadowRoot?.childNodes ?? []) {
		if (child.nodeType === 3) {
			text += child.nodeValue ?? "";
		} else if (child.nodeType === 1 && !NOT_TEXT.has((child as Element).tagName)) {
			text += elementText(child as Element);
		}
	}

	return text;
}

/** Whether `host` holds `element`, across shadow roots. */
function isHostOf(host: Element, element: Element): boolean {
	for (let at = composedParent(element); at !== null; at = composedParent(at)) {
		if (at === host) {
			return true;
		}
	}

	return false;
}

/** An element's parent, or the host of the shadow root it's at the top of. */
function composedParent(element: Element): Element | null {
	return element.parentElement ?? (element.getRootNode() as ShadowRoot).host ?? null;
}

// ── visibility and state ─────────────────────────────────────────────────────────────────────────────────────────────

const windowOf = (element: Element): Window & typeof globalThis => element.ownerDocument.defaultView as Window & typeof globalThis;

/** Playwright's visible: a non-empty box, and not `visibility: hidden` (an element with `display: contents` is visible
 *  when a child is). */
export function isVisible(element: Element): boolean {
	const style = windowOf(element).getComputedStyle(element);

	if (style.display === "contents") {
		return [...element.children].some(isVisible);
	}

	if (style.visibility === "hidden" || style.visibility === "collapse") {
		return false;
	}

	const box = element.getBoundingClientRect();

	return box.width > 0 && box.height > 0;
}

/** Hidden from assistive technology: not rendered (display: none or hidden up the tree), `visibility: hidden`, or under
 *  `aria-hidden="true"`. */
function hiddenForAria(element: Element): boolean {
	for (let at: Element | null = element; at !== null; at = composedParent(at)) {
		if (at.getAttribute("aria-hidden") === "true") {
			return true;
		}
	}

	const style = windowOf(element).getComputedStyle(element);

	if (style.visibility === "hidden" || style.visibility === "collapse") {
		return true;
	}

	// (checkVisibility is false for anything in a display: none subtree; an <option> renders through its <select>)
	const check = (element as Element & { "checkVisibility"?: () => boolean }).checkVisibility;

	// (nor is `display: contents`, a slot's, hidden for having no box of its own: what's in it renders)
	return element.tagName !== "OPTION" && style.display !== "contents" && check !== undefined && !check.call(element);
}

const DISABLEABLE = new Set(["BUTTON", "INPUT", "SELECT", "TEXTAREA", "OPTION", "OPTGROUP", "FIELDSET"]);

/** Disabled: natively (the element, an enclosing disabled <fieldset> outside its first <legend>, an <option>'s
 *  disabled <optgroup>) or by `aria-disabled="true"` on it or above it. */
export function isDisabled(element: Element): boolean {
	if (DISABLEABLE.has(element.tagName) && element.hasAttribute("disabled")) {
		return true;
	}

	for (let at = element.parentElement; at !== null; at = at.parentElement) {
		if (DISABLEABLE.has(element.tagName) && at.tagName === "FIELDSET" && at.hasAttribute("disabled") && !at.querySelector(":scope > legend")?.contains(element)) {
			return true;
		}

		if (element.tagName === "OPTION" && at.tagName === "OPTGROUP" && at.hasAttribute("disabled")) {
			return true;
		}
	}

	for (let at: Element | null = element; at !== null; at = composedParent(at)) {
		if (at.getAttribute("aria-disabled") === "true") {
			return true;
		}
	}

	return false;
}

const TEXT_INPUTS = new Set(["", "text", "search", "url", "tel", "email", "password", "number", "date", "datetime-local", "month", "week", "time", "color"]);

/** Editable: enabled, not read-only, and something that takes text — an input that does, a textarea, a select, or
 *  content-editable. */
export function isEditable(element: Element): boolean {
	if (isDisabled(element) || element.hasAttribute("readonly") || element.getAttribute("aria-readonly") === "true") {
		return false;
	}

	if (element.tagName === "INPUT") {
		return TEXT_INPUTS.has((element as HTMLInputElement).type);
	}

	return element.tagName === "TEXTAREA" || element.tagName === "SELECT" || (element as HTMLElement).isContentEditable;
}

/** Checked: a checkbox's or radio's, or `aria-checked` ("mixed" counts as checked); undefined when it can't be. */
function checkedOf(element: Element): boolean | undefined {
	if (element.tagName === "INPUT" && ["checkbox", "radio"].includes((element as HTMLInputElement).type)) {
		return (element as HTMLInputElement).checked;
	}

	const aria = element.getAttribute("aria-checked");

	return aria === null ? undefined : aria === "true" || aria === "mixed";
}

// ── roles and accessible names ───────────────────────────────────────────────────────────────────────────────────────

const INPUT_ROLES: Record<string, string> = { "button": "button", "file": "button", "submit": "button", "reset": "button", "image": "button", "checkbox": "checkbox", "radio": "radio", "range": "slider", "number": "spinbutton", "search": "searchbox", "email": "textbox", "tel": "textbox", "text": "textbox", "url": "textbox", "password": "textbox", "": "textbox" };
const SECTIONING = "article, aside, main, nav, section";
// (what HTML gives an element whatever it holds and wherever it is)
const TAG_ROLES: Record<string, string> = { "ARTICLE": "article", "ASIDE": "complementary", "BLOCKQUOTE": "blockquote", "CAPTION": "caption", "CODE": "code", "DD": "definition", "DEL": "deletion", "DETAILS": "group", "DFN": "term", "DIALOG": "dialog", "DT": "term", "EM": "emphasis", "FIELDSET": "group", "FIGURE": "figure", "HR": "separator", "INS": "insertion", "LI": "listitem", "MAIN": "main", "MARK": "mark", "MENU": "list", "METER": "meter", "NAV": "navigation", "OL": "list", "OPTGROUP": "group", "OPTION": "option", "OUTPUT": "status", "P": "paragraph", "PROGRESS": "progressbar", "SEARCH": "search", "STRONG": "strong", "SUB": "subscript", "SUP": "superscript", "SVG": "img", "TABLE": "table", "TBODY": "rowgroup", "TEXTAREA": "textbox", "TFOOT": "rowgroup", "THEAD": "rowgroup", "TIME": "time", "TR": "row", "UL": "list" };

/** An element's role: its `role` attribute's first token, else the one HTML gives it (the common ones). */
export function roleOf(element: Element): string | undefined {
	const explicit = element.getAttribute("role")?.trim().split(/\s+/u)[0];

	if (explicit !== undefined && explicit !== "") {
		return explicit;
	}

	// (an <svg>'s is lowercase in an HTML page)
	const tag = element.tagName.toUpperCase();
	const named = (): boolean => element.hasAttribute("aria-label") || element.hasAttribute("aria-labelledby") || element.hasAttribute("title");

	switch (tag) {
		case "A": case "AREA": return element.hasAttribute("href") ? "link" : undefined;
		case "BUTTON": return "button";
		case "INPUT": {
			const input = element as HTMLInputElement;

			if (input.type === "hidden") {
				return undefined;
			}

			return input.hasAttribute("list") && ["", "text", "search", "email", "tel", "url"].includes(input.type) ? "combobox" : INPUT_ROLES[input.type] ?? "textbox";
		}
		case "SELECT": return (element as HTMLSelectElement).multiple || (element as HTMLSelectElement).size > 1 ? "listbox" : "combobox";
		case "IMG": return element.getAttribute("alt") === "" && !named() ? "presentation" : "img";
		case "H1": case "H2": case "H3": case "H4": case "H5": case "H6": return "heading";
		case "HEADER": return element.closest(SECTIONING) === null || element.closest(SECTIONING) === element ? "banner" : undefined;
		case "FOOTER": return element.closest(SECTIONING) === null || element.closest(SECTIONING) === element ? "contentinfo" : undefined;
		case "SECTION": return named() ? "region" : undefined;
		case "FORM": return named() ? "form" : undefined;
		case "TD": return "cell";
		case "TH": return element.closest("thead") !== null || element.getAttribute("scope") === "col" ? "columnheader" : "rowheader";
		default: return TAG_ROLES[tag];
	}
}

/** Roles whose name comes from their content when nothing names them (WAI-ARIA's "name from: contents"). */
const NAME_FROM_CONTENT = new Set(["button", "cell", "checkbox", "columnheader", "gridcell", "heading", "link", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "radio", "row", "rowheader", "switch", "tab", "tooltip", "treeitem"]);

/** A subtree's text for a name: text nodes, an image's alt, a named element's name, hidden parts left out, a space
 *  around what renders as a block. */
// (inside a label, each control gives its value and all else its text: `within` is what's being named, which gives neither)
function contentName(element: Element, includeHidden: boolean, within?: Element): string {
	let text = "";
	// (what it renders: an open shadow root's instead of its own children, and a slot's assigned nodes, or else its fallback)
	const assigned = element.tagName === "SLOT" ? (element as HTMLSlotElement).assignedNodes() : [];
	const children = element.shadowRoot?.childNodes ?? (assigned.length > 0 ? assigned : element.childNodes);

	for (const child of children) {
		if (child.nodeType === 3) {
			text += child.nodeValue ?? "";
			continue;
		}

		if (child.nodeType !== 1 || NOT_TEXT.has((child as Element).tagName)) {
			continue;
		}

		const each = child as Element;

		if (!includeHidden && hiddenForAria(each)) {
			continue;
		}

		const part = each === within ? "" : partName(each, includeHidden, within);
		const display = windowOf(each).getComputedStyle(each).display;

		text += display === "inline" && each.tagName !== "BR" ? part : ` ${part} `;
	}

	return text;
}

// Roles whose text isn't part of what they're in: a spinner's or a badge's status, say, inside a button.
const NOT_IN_CONTENT = new Set(["alert", "alertdialog", "application", "article", "banner", "blockquote", "complementary", "dialog", "feed", "figure", "form", "grid", "group", "img", "log", "main", "marquee", "math", "menu", "menubar", "navigation", "note", "radiogroup", "search", "separator", "status", "tablist", "tabpanel", "timer", "toolbar", "tree", "treegrid"]);
const RANGES = new Set(["meter", "progressbar", "scrollbar", "slider", "spinbutton"]);
// (roles ARIA doesn't let be named)
const NAMELESS = new Set(["caption", "code", "definition", "deletion", "emphasis", "generic", "insertion", "mark", "paragraph", "presentation", "strong", "subscript", "superscript", "term", "time"]);

/** What an element inside a label, or a button's own content, adds to that name. */
function partName(element: Element, includeHidden: boolean, within?: Element): string {
	const role = roleOf(element) ?? "";

	if (role === "textbox" || role === "searchbox") {
		return (element as HTMLInputElement).value ?? element.textContent;
	}

	if (element.tagName === "SELECT") {
		return [...(element as HTMLSelectElement).selectedOptions].map((option) => option.label).join(" ");
	}

	if (RANGES.has(role)) {
		return element.getAttribute("aria-valuetext") ?? element.getAttribute("aria-valuenow") ?? element.getAttribute("value") ?? "";
	}

	const label = element.getAttribute("aria-label")?.trim();

	if (label !== undefined && label !== "") {
		return label;
	}

	if (element.tagName === "IMG") {
		return element.getAttribute("alt") ?? "";
	}

	if (element.tagName === "svg") {
		return element.querySelector(":scope > title")?.textContent ?? "";
	}

	return within === undefined && NOT_IN_CONTENT.has(role) ? element.getAttribute("title") ?? "" : contentName(element, includeHidden, within);
}

/** An element's accessible name, the common parts of the computation: aria-labelledby, aria-label, a control's labels,
 *  an image's alt, a button-like input's value, a fieldset's legend, a table's caption, its content (for the roles
 *  named from it), its title, and a text field's placeholder last. */
export function nameOf(element: Element, includeHidden = false): string {
	const document = element.ownerDocument;
	const labelledBy = element.getAttribute("aria-labelledby")?.trim();

	if (NAMELESS.has(roleOf(element) ?? "")) {
		return "";
	}

	if (labelledBy !== undefined && labelledBy !== "") {
		const named = labelledBy.split(/\s+/u).map((id) => document.getElementById(id)).filter((each) => each !== null).map((each) => normalized(each.getAttribute("aria-label") ?? contentName(each, true, element)));

		if (named.join("") !== "") {
			return normalized(named.join(" "));
		}
	}

	const label = element.getAttribute("aria-label")?.trim();

	if (label !== undefined && label !== "") {
		return normalized(label);
	}

	const tag = element.tagName;

	if (tag === "INPUT" && ["button", "submit", "reset"].includes((element as HTMLInputElement).type)) {
		const input = element as HTMLInputElement;

		return normalized(input.value !== "" || input.hasAttribute("value") ? input.value : input.type === "submit" ? "Submit" : input.type === "reset" ? "Reset" : "");
	}

	if (tag === "INPUT" && (element as HTMLInputElement).type === "image" || tag === "IMG" || tag === "AREA") {
		const alt = element.getAttribute("alt");

		if (alt !== null) {
			return normalized(alt);
		}
	}

	const labels = (element as HTMLInputElement).labels;

	if (labels !== undefined && labels !== null && labels.length > 0) {
		return normalized([...labels].map((each) => contentName(each, includeHidden, element)).join(" "));
	}

	if (tag === "FIELDSET") {
		const legend = element.querySelector(":scope > legend");

		if (legend !== null) {
			return normalized(contentName(legend, includeHidden, element));
		}
	}

	if (tag === "TABLE" || tag === "FIGURE" || tag === "svg") {
		const caption = element.querySelector(":scope > caption, :scope > figcaption, :scope > title");

		if (caption !== null) {
			return normalized(tag === "svg" ? caption.textContent ?? "" : contentName(caption, includeHidden, element));
		}
	}

	const role = roleOf(element);

	if (role !== undefined && NAME_FROM_CONTENT.has(role)) {
		const content = normalized(contentName(element, includeHidden));

		if (content !== "") {
			return content;
		}
	}

	const title = element.getAttribute("title");

	if (title !== null && title.trim() !== "") {
		return normalized(title);
	}

	return normalized(element.getAttribute("placeholder") ?? "");
}

/** A heading's level: an h1–h6's own (its aria-level doesn't change it, as in Playwright), else its aria-level. */
function headingLevel(element: Element): number | undefined {
	if (/^H[1-6]$/u.test(element.tagName)) {
		return Number(element.tagName[1]);
	}

	const aria = Number(element.getAttribute("aria-level"));

	return Number.isInteger(aria) && aria > 0 ? aria : undefined;
}

function selectedOf(element: Element): boolean | undefined {
	if (element.tagName === "OPTION") {
		return (element as HTMLOptionElement).selected;
	}

	const aria = element.getAttribute("aria-selected");

	return aria === null ? undefined : aria === "true";
}

/** Whether `element` is what a role step asks for. */
function roleMatches(element: Element, step: Extract<Step, { "kind": "role" }>): boolean {
	if (roleOf(element) !== step.role || (step.includeHidden !== true && hiddenForAria(element))) {
		return false;
	}

	if (step.checked !== undefined && checkedOf(element) !== step.checked) {
		return false;
	}

	if (step.disabled !== undefined && isDisabled(element) !== step.disabled) {
		return false;
	}

	// (without aria-expanded it's neither expanded nor collapsed: `expanded: false` doesn't find it)
	if (step.expanded !== undefined && (element.getAttribute("aria-expanded") === null || (element.getAttribute("aria-expanded") === "true") !== step.expanded)) {
		return false;
	}

	if (step.pressed !== undefined && (element.getAttribute("aria-pressed") === "true") !== step.pressed) {
		return false;
	}

	if (step.selected !== undefined && selectedOf(element) !== step.selected) {
		return false;
	}

	if (step.level !== undefined && headingLevel(element) !== step.level) {
		return false;
	}

	return step.name === undefined || matches(nameOf(element, step.includeHidden === true), step.name, step.exact);
}

// ── what a page says ─────────────────────────────────────────────────────────────────────────────────────────────────

/** An element as a page's outline has it: its role, name and state, and what's in it. */
interface Said { "role": string; "name": string; "states": string[]; "props": [string, string][]; "children": (Said | string)[] }

// The roles each state is said of.
const CHECKABLE = new Set(["checkbox", "menuitemcheckbox", "menuitemradio", "option", "radio", "switch", "treeitem"]);
const EXPANDABLE = new Set(["application", "button", "checkbox", "columnheader", "combobox", "gridcell", "link", "listbox", "menuitem", "menuitemcheckbox", "menuitemradio", "row", "rowheader", "switch", "tab", "treeitem"]);
const LEVELLED = new Set(["heading", "listitem", "row", "treeitem"]);
const REQUIRABLE = new Set(["checkbox", "columnheader", "combobox", "gridcell", "listbox", "radiogroup", "rowheader", "searchbox", "spinbutton", "switch", "textbox", "tree", "treegrid"]);
const SELECTABLE = new Set(["columnheader", "gridcell", "option", "row", "rowheader", "tab", "treeitem"]);
const NEVER_DISABLED = new Set(["alert", "article", "banner", "blockquote", "caption", "cell", "code", "complementary", "contentinfo", "definition", "deletion", "dialog", "emphasis", "figure", "form", "heading", "img", "insertion", "list", "listitem", "main", "mark", "meter", "navigation", "paragraph", "progressbar", "region", "rowgroup", "search", "status", "strong", "subscript", "superscript", "table", "tabpanel", "term", "time", "tooltip"]);

function statesOf(element: Element, role: string): string[] {
	const states: string[] = [];
	const mixed = (name: string): boolean => element.getAttribute(name) === "mixed";
	const level = headingLevel(element);

	if (CHECKABLE.has(role) && checkedOf(element) === true || (element as HTMLInputElement).indeterminate === true) {
		states.push(mixed("aria-checked") || (element as HTMLInputElement).indeterminate === true ? "checked=mixed" : "checked");
	}

	// (a disabled fieldset is said of what's in it)
	if (!NEVER_DISABLED.has(role) && isDisabled(element) && !(element.tagName === "FIELDSET" && element.hasAttribute("disabled"))) {
		states.push("disabled");
	}

	if (EXPANDABLE.has(role) && element.getAttribute("aria-expanded") === "true") {
		states.push("expanded");
	}

	if (LEVELLED.has(role) && level !== undefined) {
		states.push(`level=${String(level)}`);
	}

	if (role === "button" && (element.getAttribute("aria-pressed") === "true" || mixed("aria-pressed"))) {
		states.push(mixed("aria-pressed") ? "pressed=mixed" : "pressed");
	}

	if (REQUIRABLE.has(role) && (element.hasAttribute("required") || element.getAttribute("aria-required") === "true")) {
		states.push("required");
	}

	if (SELECTABLE.has(role) && selectedOf(element) === true) {
		states.push("selected");
	}

	return states;
}

/** Runs of text joined, whitespace collapsed; and none, where all it says is its element's name. */
function joined(children: (Said | string)[], name: string): (Said | string)[] {
	const merged: (Said | string)[] = [];

	for (const child of children) {
		if (typeof child === "string" && typeof merged.at(-1) === "string") {
			merged.push(String(merged.pop()) + child);
		} else {
			merged.push(child);
		}
	}

	const said = merged.map((child) => (typeof child === "string" ? normalized(child) : child)).filter((child) => child !== "");

	return said.length === 1 && said[0] === name ? [] : said;
}

/** What `element` says, put in `into`: itself where it has a role, else what's in it. */
function sayInto(into: (Said | string)[], element: Element): void {
	if (NOT_TEXT.has(element.tagName) || hiddenForAria(element)) {
		return;
	}

	const role = element.tagName === "IFRAME" ? "iframe" : roleOf(element);
	const input = ["INPUT", "TEXTAREA"].includes(element.tagName) && !["checkbox", "radio", "file"].includes((element as HTMLInputElement).type);
	const itself = role === undefined || role === "presentation" || role === "none"
		? undefined
		: { "role": role, "name": role === "iframe" ? "" : nameOf(element), "states": statesOf(element, role), "props": [], "children": input ? [(element as HTMLInputElement).value] : [] } as Said;
	const children = itself?.children ?? into;
	const block = windowOf(element).getComputedStyle(element).display === "inline" && element.tagName !== "BR" ? "" : " ";
	const assigned = element.tagName === "SLOT" ? (element as HTMLSlotElement).assignedNodes() : [];

	children.push(block);

	// (its own children that no slot shows aren't rendered, and those one does are said there)
	for (const child of element.shadowRoot?.childNodes ?? (assigned.length > 0 ? assigned : element.childNodes)) {
		if (child.nodeType === 1) {
			sayInto(children, child as Element);
		} else if (child.nodeType === 3 && role !== "textbox" && !(element.tagName === "DETAILS" && !(element as HTMLDetailsElement).open)) {
			children.push(child.nodeValue ?? "");
		}
	}

	children.push(block);

	if (itself === undefined) {
		return;
	}

	itself.children = joined(children, itself.name);

	if (role === "link" && element.hasAttribute("href")) {
		itself.props.push(["url", element.getAttribute("href")!]);
	}

	const placeholder = element.getAttribute("placeholder");

	if (role === "textbox" && placeholder !== null && placeholder !== itself.name) {
		itself.props.push(["placeholder", placeholder]);
	}

	into.push(itself);
}

/** Whether YAML would read `text` as something else than the text it is. */
function quotable(text: string): boolean {
	return text === "" || /^\s|\s$|^-|[\n:](?:\s|$)|\s#|[\n\r]|^[&*\],?!>|@"'#%[]|[{}`]/u.test(text) || !Number.isNaN(Number(text)) || /^(?:y|n|yes|no|true|false|on|off|null|~|[-+]?\.(?:inf|nan))$/iu.test(text);
}

function outlined(said: (Said | string)[], depth: number): string[] {
	const indent = "  ".repeat(depth);
	const value = (text: string): string => (quotable(text) ? JSON.stringify(text) : text);

	return said.flatMap((each) => {
		if (typeof each === "string") {
			return [`${indent}- text: ${value(each)}`];
		}

		const key = [each.role, ...each.name === "" ? [] : [JSON.stringify(each.name)], ...each.states.map((state) => `[${state}]`)].join(" ");
		const written = `${indent}- ${quotable(key) ? `'${key.replaceAll("'", "''")}'` : key}`;

		if (each.props.length === 0 && each.children.length === 0) {
			return [written];
		}

		if (each.props.length === 0 && each.children.length === 1 && typeof each.children[0] === "string") {
			return [`${written}: ${value(each.children[0])}`];
		}

		return [`${written}:`, ...each.props.map(([name, text]) => `${indent}  - /${name}: ${value(text)}`), ...outlined(each.children, depth + 1)];
	});
}

/** What `element` says to assistive technology, as Playwright's ariaSnapshot writes it: a line for each role, with its
 *  name and states, and text, nested as they are. */
function outlineOf(element: Element): string {
	const said: (Said | string)[] = [];

	sayInto(said, element);

	return outlined(joined(said, ""), 0).join("\n");
}

/** A form control's label texts: aria-labelledby's, aria-label, and its <label>s'. */
function labelTexts(element: Element): string[] {
	const texts: string[] = [];
	const document = element.ownerDocument;

	for (const id of element.getAttribute("aria-labelledby")?.trim().split(/\s+/u) ?? []) {
		const each = id === "" ? null : document.getElementById(id);

		if (each !== null) {
			texts.push(elementText(each));
		}
	}

	const label = element.getAttribute("aria-label");

	if (label !== null) {
		texts.push(label);
	}

	for (const each of (element as HTMLInputElement).labels ?? []) {
		texts.push(elementText(each));
	}

	return texts;
}

// ── resolving steps ──────────────────────────────────────────────────────────────────────────────────────────────────

type Scope = Document | Element;

/** Every element within `scope`, in document order, going into open shadow roots: each root's after its host. */
function within(scope: Scope | ShadowRoot): Element[] {
	const found: Element[] = [];
	const shadow = (scope as Element).shadowRoot;

	if (shadow !== undefined && shadow !== null) {
		found.push(...within(shadow));
	}

	for (const element of scope.querySelectorAll("*")) {
		found.push(element);

		if (element.shadowRoot !== null) {
			found.push(...within(element.shadowRoot));
		}
	}

	return found;
}

/** A selector list's complex selectors, each its compounds and the combinator before each: split only at the top level,
 *  not inside a string, `[…]` or `(…)`. Each compound is the browser's own to match. */
function splitSelector(selector: string): { "combinator": string; "compound": string }[][] {
	const complexes: { "combinator": string; "compound": string }[][] = [[]];
	let compound = "";
	let combinator = "";
	let depth = 0;
	let quote = "";

	const finish = (): void => {
		if (compound !== "") {
			complexes.at(-1)!.push({ "combinator": combinator, "compound": compound });
			compound = "";
			combinator = "";
		}
	};

	for (let at = 0; at < selector.length; at += 1) {
		const character = selector[at]!;

		if (quote !== "") {
			compound += character;

			if (character === "\\") {
				at += 1;
				compound += selector[at] ?? "";
			} else if (character === quote) {
				quote = "";
			}
		} else if (character === "\"" || character === "'") {
			quote = character;
			compound += character;
		} else if (character === "\\") {
			at += 1;
			compound += character + (selector[at] ?? "");
		} else if (character === "(" || character === "[") {
			depth += 1;
			compound += character;
		} else if (character === ")" || character === "]") {
			depth -= 1;
			compound += character;
		} else if (depth > 0) {
			compound += character;
		} else if (character === ",") {
			finish();
			complexes.push([]);
		} else if (character === ">" || character === "+" || character === "~") {
			finish();
			combinator = character;
		} else if (/\s/u.test(character)) {
			finish();

			if (combinator === "" && complexes.at(-1)!.length > 0) {
				combinator = " ";
			}
		} else {
			compound += character;
		}
	}

	finish();

	return complexes;
}

/** Whether `element` matches `compounds[index]` and what's before it, across shadow boundaries. */
function matchesFrom(element: Element, compounds: { "combinator": string; "compound": string }[], index: number, scope: Scope): boolean {
	const { compound, combinator } = compounds[index]!;

	if (compound === ":scope" ? element !== scope : !element.matches(compound)) {
		return false;
	}

	if (index === 0) {
		return combinator === "" || combinator === " ";
	}

	switch (combinator) {
		case ">": {
			const parent = composedParent(element);

			return parent !== null && matchesFrom(parent, compounds, index - 1, scope);
		}
		case "+": {
			const sibling = element.previousElementSibling;

			return sibling !== null && matchesFrom(sibling, compounds, index - 1, scope);
		}
		case "~": {
			for (let sibling = element.previousElementSibling; sibling !== null; sibling = sibling.previousElementSibling) {
				if (matchesFrom(sibling, compounds, index - 1, scope)) {
					return true;
				}
			}

			return false;
		}
		default: {
			for (let parent = composedParent(element); parent !== null; parent = composedParent(parent)) {
				if (matchesFrom(parent, compounds, index - 1, scope)) {
					return true;
				}
			}

			return false;
		}
	}
}

/** What a CSS selector finds within `scope`, going into open shadow roots, as Playwright's does. */
function byCss(scope: Scope, selector: string): Iterable<Element> {
	const everything = within(scope);

	// (no shadow root in reach: the browser's own, as nothing needs crossing)
	if (!everything.some((element) => element.getRootNode() !== scope.ownerDocument && element.getRootNode() !== scope)) {
		return scope.querySelectorAll(selector);
	}

	const complexes = splitSelector(selector);

	return everything.filter((element) => complexes.some((compounds) => compounds.length > 0 && matchesFrom(element, compounds, compounds.length - 1, scope)));
}

/** What a text step finds: the elements whose text matches and none of whose child elements' does — the smallest that
 *  holds the text, as Playwright's getByText. */
function byText(scope: Scope, text: TextMatch, exact: boolean | undefined): Element[] {
	// (the scope itself too, as Playwright's: `locator("h2").getByText(…)` can find the h2)
	return [...scope.nodeType === 1 ? [scope as Element] : [], ...within(scope)].filter((element) => !NOT_TEXT.has(element.tagName) && element.closest("head") === null && matches(elementText(element), text, exact) && ![...element.children, ...element.shadowRoot?.children ?? []].some((child) => matches(elementText(child), text, exact)));
}

function stepFrom(scopes: Scope[], step: Step): Element[] {
	const found = new Set<Element>();
	const add = (elements: Iterable<Element>): void => {
		for (const each of elements) {
			found.add(each);
		}
	};

	for (const scope of scopes) {
		switch (step.kind) {
			case "css": add(byCss(scope, step.selector)); break;
			case "role": add(within(scope).filter((element) => roleMatches(element, step))); break;
			case "text": add(byText(scope, step.text, step.exact)); break;
			case "label": add(within(scope).filter((element) => labelTexts(element).some((text) => matches(text, step.text, step.exact)))); break;
			case "placeholder": add(within(scope).filter((element) => element.hasAttribute("placeholder") && matches(element.getAttribute("placeholder") ?? "", step.text, step.exact))); break;
			case "altText": add(within(scope).filter((element) => element.hasAttribute("alt") && matches(element.getAttribute("alt") ?? "", step.text, step.exact))); break;
			case "title": add(within(scope).filter((element) => element.hasAttribute("title") && matches(element.getAttribute("title") ?? "", step.text, step.exact))); break;
			case "testId": add(within(scope).filter((element) => element.hasAttribute("data-testid") && matches(element.getAttribute("data-testid") ?? "", step.id, true))); break;
			default: break;
		}
	}

	return inOrder(found);
}

// In document order, as a selector's matches are, whichever scope found them; what's across a shadow boundary has no order
// to compare, and stays in the order found.
function inOrder(found: Set<Element>): Element[] {
	return [...found].sort((one, other) => {
		const position = one === other ? 1 : one.compareDocumentPosition(other);

		return position & 1 ? 0 : position & 4 ? -1 : 1;
	});
}

/** The elements `steps` find from `scopes`, in document order: each step within what the one before found. */
function resolveFrom(scopes: Scope[], steps: Step[]): Element[] {
	let from = scopes;
	let current: Element[] | undefined;

	for (const step of steps) {
		if (step.kind === "frame") {
			// (what isn't an iframe, or isn't loaded, or is another origin's has no document here: nothing to find in it, yet)
			from = (current ?? []).flatMap((element) => (element as HTMLIFrameElement).contentDocument ?? []);

			for (const each of from) {
				keepFocus(each as Document);
			}
			current = undefined;
		} else if (step.kind === "nth") {
			const list = current ?? [];
			const at = step.index < 0 ? list.length + step.index : step.index;

			current = at >= 0 && at < list.length ? [list[at]] : [];
		} else if (step.kind === "or") {
			current = inOrder(new Set([...current ?? [], ...resolveFrom(scopes, step.steps)]));
		} else if (step.kind === "filter") {
			current = (current ?? []).filter((element) => (step.hasText === undefined || matches(elementText(element), step.hasText))
				&& (step.hasNotText === undefined || !matches(elementText(element), step.hasNotText))
				&& (step.has === undefined || resolveFrom([element], step.has).length > 0)
				&& (step.hasNot === undefined || resolveFrom([element], step.hasNot).length === 0)
				&& (step.visible === undefined || isVisible(element) === step.visible));
		} else {
			current = stepFrom(current ?? from, step);
		}
	}

	return current ?? [];
}

/** The elements `steps` find in `document` (a filter's `has` finds them inside the element it filters). */
export function resolve(document: Document, steps: Step[]): Element[] {
	return resolveFrom([document], steps);
}

// ── acting ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** An element as an error names it: its tag, id and classes, and the start of its text. */
function describe(element: Element): string {
	const id = element.id === "" ? "" : `#${element.id}`;
	const classes = [...element.classList].slice(0, 2).map((each) => "." + each).join("");
	const text = normalized(elementText(element)).slice(0, 40);

	return `<${element.tagName.toLowerCase()}${id}${classes}>${text === "" ? "" : ` "${text}"`}`;
}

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

	const hitAtMiddle = (): Element | null => hitAt(element);
	// (nor is it covered by its own host: a slot's content, or a button in a shadow root, hits what holds it)
	const covered = (hit: Element | null): hit is Element => hit !== null && !isIn(hit, element) && !isHostOf(hit, element);

	if (covered(hitAtMiddle())) {
		// (scrolled out of a scrolling box, in view of the window: scrolled to, as Playwright does when a click is blocked)
		element.scrollIntoView({ "block": "center", "inline": "center" });

		const hit = hitAtMiddle();

		if (covered(hit)) {
			return `${describe(hit)} is on top of ${describe(element)}`;
		}
	}

	return undefined;
}

/** What's at `element`'s middle, as a pointer there hits it: into shadow roots, for what's really there. */
function hitAt(element: Element): Element | null {
	const box = element.getBoundingClientRect();
	const x = box.left + box.width / 2;
	const y = box.top + box.height / 2;
	let hit = element.ownerDocument.elementFromPoint(x, y);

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

/** Set a form control's value as typing would, so a framework watching the element sees it: through its prototype's
 *  setter (React tracks the instance's), then input and change. */
function setValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
	const view = windowOf(element);
	const prototype = element.tagName === "TEXTAREA" ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype;

	Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(element, value);
	element.dispatchEvent(new view.InputEvent("input", { "bubbles": true, "composed": true, "inputType": "insertText", "data": value }));
	element.dispatchEvent(new view.Event("change", { "bubbles": true }));
}

/** A key as Playwright names it (`Enter`, `a`, `Control+a`, `Shift+Tab`): the key, and its modifiers. */
/** What's used of an EditContext (not in TypeScript's DOM yet). */
interface TextContext extends EventTarget { "selectionStart": number; "selectionEnd": number; "updateText": (start: number, end: number, text: string) => void; "updateSelection": (start: number, end: number) => void }

/** Whether `ControlOrMeta` means Meta here, as Playwright's. */
const onMac = (): boolean => /Mac/u.test(globalThis.navigator?.platform ?? "");

function parseKey(combo: string): { "key": string; "ctrlKey": boolean; "shiftKey": boolean; "altKey": boolean; "metaKey": boolean } {
	const parts = combo === "+" ? ["+"] : combo.split("+");
	const key = parts.at(-1) ?? "";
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

/** Press one key on `element` (focused): keydown, the key's effect unless prevented — a character typed, Backspace,
 *  Enter submitting a field's form or breaking a textarea's line, select-all — then keyup. */
function pressKey(element: Element, combo: string): void {
	const view = windowOf(element);
	// (a line's end is typed with Enter, as Playwright's keyboard has it)
	const parsed = parseKey(combo === "\n" || combo === "\r" ? "Enter" : combo);
	// (and the legacy codes a real key sends, which plenty still read: xterm, Monaco)
	const { code, keyCode } = keyCodes(parsed.key);
	const init = { ...parsed, "bubbles": true, "cancelable": true, "composed": true, "code": code, "keyCode": keyCode, "which": keyCode, "view": view };
	const field = element.tagName === "INPUT" || element.tagName === "TEXTAREA" ? element as HTMLInputElement | HTMLTextAreaElement : undefined;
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
				setValue(field, field.value.slice(0, start) + parsed.key + field.value.slice(end));
				select(start + 1);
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

	element.dispatchEvent(new view.KeyboardEvent("keyup", init));
}

/** Choose a select's options by value or label (or index): the ones chosen, by value. */
function selectOptions(select: HTMLSelectElement, wanted: unknown[]): string[] | string {
	const options = [...select.options];
	const chosen = wanted.map((want) => options.find((option, index) => (typeof want === "string" ? option.value === want || normalized(option.label) === normalized(want) : typeof want === "object" && want !== null && (("value" in want && option.value === want.value) || ("label" in want && option.label === want.label) || ("index" in want && index === want.index)))));

	if (chosen.some((option) => option === undefined)) {
		return `no option ${JSON.stringify(wanted[chosen.indexOf(undefined)])} in ${describe(select)}`;
	}

	if (!select.multiple && chosen.length > 1) {
		return `${describe(select)} takes one option, not ${String(chosen.length)}`;
	}

	for (const option of options) {
		option.selected = chosen.includes(option);
	}

	const view = windowOf(select);

	select.dispatchEvent(new view.Event("input", { "bubbles": true, "composed": true }));
	select.dispatchEvent(new view.Event("change", { "bubbles": true }));

	return chosen.map((option) => (option as HTMLOptionElement).value);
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
		return { "error": `strict mode violation: it resolved to ${String(found.length)} elements: ${found.slice(0, 5).map(describe).join(", ")}${found.length > 5 ? ", …" : ""}` };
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
		case "ariaSnapshot": return { "done": true, "value": outlineOf(element) };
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
			const view = windowOf(element);

			element.dispatchEvent(new view.Event(String(args[0]), { "bubbles": true, "cancelable": true, "composed": true, ...args[1] as object }));

			return { "done": true };
		}
		case "fill":
		case "clear": {
			const value = op.action === "clear" ? "" : String(args[0]);

			if (element.tagName === "INPUT" && !TEXT_INPUTS.has((element as HTMLInputElement).type)) {
				return { "error": `${describe(element)} (type ${(element as HTMLInputElement).type}) can't be filled` };
			}

			if (op.force !== true && (!isVisible(element) || !isEditable(element))) {
				return { "done": false, "why": `${describe(element)} isn't ${isVisible(element) ? "editable" : "visible"}` };
			}

			(element as HTMLElement).focus();

			if (element.tagName === "INPUT" || element.tagName === "TEXTAREA") {
				setValue(element as HTMLInputElement, value);
			} else if ((element as HTMLElement).isContentEditable) {
				element.textContent = value;
				element.dispatchEvent(new (windowOf(element).InputEvent)("input", { "bubbles": true, "composed": true, "inputType": "insertText", "data": value }));
			} else {
				return { "error": `${describe(element)} isn't an <input>, <textarea> or content-editable` };
			}

			return { "done": true };
		}
		case "press":
		case "pressSequentially": {
			(element as HTMLElement).focus();

			for (const key of op.action === "press" ? [String(args[0])] : [...String(args[0])]) {
				pressKey(element, key);
			}

			return { "done": true };
		}
		case "selectOption": {
			if (element.tagName !== "SELECT") {
				return { "error": `${describe(element)} isn't a <select>` };
			}

			if (op.force !== true && (!isVisible(element) || isDisabled(element))) {
				return { "done": false, "why": `${describe(element)} isn't ${isVisible(element) ? "enabled" : "visible"}` };
			}

			const chosen = selectOptions(element as HTMLSelectElement, Array.isArray(args[0]) ? args[0] : [args[0]]);

			return typeof chosen === "string" ? { "done": false, "why": chosen } : { "done": true, "value": chosen };
		}
		default: return { "error": `no action ${op.action}` };
	}
}
