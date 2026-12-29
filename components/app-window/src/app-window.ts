import type { IDockviewPanel } from "theme/dockview";
import type { Box } from "./dock";
import { component } from "theme/component";
import { recipe } from "theme/stitches";
import { barHeight, boxOf, close, floatingOf, open, resize } from "./dock";
import "@brianjenkins94/icon-button";

// What it takes and fires: its custom-elements.json and `appWindow()`'s options are made from this.
export const definition = {
	"tag": "app-window",
	"description": "A window over the page: dragged by its bar, sized by its edges, and grouped with another or set beside it by dragging its tab there.",
	"attributes": {
		"label": "Its title, on its tab.",
		"closable": "Shows a close control, which fires app-close.",
		"collapsed": "Only its bar shows (reflected).",
		"width": "Its width, in px, until it's sized by hand (default: 420).",
		"body-height": "Its body's height, in px, until it's sized by hand (default: 240).",
		"storage-key": "Keeps its place, its size, and whether it's collapsed, under this key.",
		"initial-left": "Where it opens with no place saved: px from the left (default: centred).",
		"initial-top": "Where it opens with no place saved: px from the top (default: centred)."
	},
	"slots": {
		"header-actions": "Controls in its bar, before its own.",
		"": "Its body: one element (the window gives it its size; more than one are laid one over another)."
	},
	"events": {
		"app-close": "Its close control was clicked.",
		"app-collapse": "It was collapsed or expanded.",
		"app-front": "It came to the front: opened, or chosen among the others."
	}
} as const;

// Its body, all of the room its window has under the bar, its children one over another.
const body = recipe({
	"display": "grid",
	"grid": "minmax(0, 1fr) / minmax(0, 1fr)",
	"height": "100%",
	"overflow": "hidden",
	"background": "var(--wa-color-surface-raised)",
	"& > *": {
		"gridArea": "1 / 1",
		"minHeight": 0,
		"padding": "var(--app-window-padding, var(--wa-space-s))",
		"overflow": "hidden"
	}
});

const WIDTH = 420;
const BODY_HEIGHT = 240;

type Persisted = Partial<Box> & { "collapsed"?: boolean };

const STORE = "wa-win:";

function loadState(key: string | null): Persisted {
	try {
		return key === null
			? {}
			: JSON.parse(localStorage.getItem(STORE + key) ?? "{}") as Persisted;
	} catch {
		return {};
	}
}

function saveState(key: string | null, state: Persisted): void {
	try {
		if (key !== null) {
			localStorage.setItem(STORE + key, JSON.stringify(state));
		}
	} catch {
		/* private mode / disabled */
	}
}

// It's put in its page's dock when it's added to the page, wherever that was, and is taken out as any element is, by
// `remove()`. Its body is never moved again after that, so a page in it isn't loaded again.
export class AppWindow extends HTMLElement {
	public static observedAttributes = [
		"label",
		"closable",
		"collapsed",
		"width",
		"body-height"
	];

	// Where it opens when it has no place of its own saved. Default: centred.
	public "initialLeft"?: number;
	public "initialTop"?: number;

	readonly #bar = document.createElement("div");
	readonly #collapse = document.createElement("icon-button");
	readonly #close = document.createElement("icon-button");
	#panel: IDockviewPanel | undefined;
	#opening = false;
	// Its height before it was collapsed.
	#expanded: number | undefined;

	public constructor() {
		super();
		this.#bar.className = "app-window-controls wa-cluster wa-flex-nowrap wa-gap-3xs";
		this.#collapse.setAttribute("icon", "minus");
		this.#collapse.setAttribute("label", "Collapse");
		this.#close.hidden = true;
		this.#close.setAttribute("icon", "x");
		this.#close.setAttribute("label", "Close");
		this.#close.addEventListener("click", () => { this.#askToClose(); });
		this.#collapse.addEventListener("click", () => {
			this.collapsed = !this.collapsed;
		});
		this.#bar.append(this.#collapse, this.#close);
	}

	public get "label"(): string {
		return this.getAttribute("label") ?? "";
	}

	public set "label"(value: string) {
		this.setAttribute("label", value);
	}

	public get "collapsed"(): boolean {
		return this.hasAttribute("collapsed");
	}

	public set "collapsed"(value: boolean) {
		this.toggleAttribute("collapsed", value);
	}

	public get "storageKey"(): string | null {
		return this.getAttribute("storage-key");
	}

	public set "storageKey"(value: string) {
		this.setAttribute("storage-key", value);
	}

	// Its body can be seen: it's neither collapsed nor behind another's tab.
	public get "bodyShown"(): boolean {
		return this.#panel?.api.isVisible === true && !this.collapsed;
	}

	public connectedCallback(): void {
		if (this.#panel !== undefined || this.#opening) {
			return;
		}

		const { collapsed = this.collapsed, ...place } = loadState(this.storageKey);

		this.classList.add(body());
		this.#bar.prepend(...this.querySelectorAll(":scope > [slot=header-actions]"));

		// (the dock takes it as it's put in, which disconnects it here and connects it there)
		this.#opening = true;
		this.#panel = open({
			"element": this,
			"label": this.label,
			"bar": this.#bar,
			"askToClose": () => { this.#askToClose(); },
			"dockChanged": (byHand) => { this.#follow(byHand); },
			"cameToFront": () => { this.dispatchEvent(new Event("app-front")); }
		}, {
			"left": 0,
			"top": 0,
			"width": WIDTH,
			"height": BODY_HEIGHT
		});
		this.#opening = false;

		this.#size();

		const floating = floatingOf(this.#panel);

		floating.position({
			...place.width !== undefined && { "width": place.width },
			...place.height !== undefined && { "height": place.height }
		});

		const { width, height } = boxOf(floating);
		const initial = (name: string, property?: number) => property ?? (this.hasAttribute(name)
			? Number(this.getAttribute(name))
			: undefined);

		this.moveTo(place.left ?? initial("initial-left", this.initialLeft) ?? (window.innerWidth - width) / 2, place.top ?? initial("initial-top", this.initialTop) ?? (window.innerHeight - height) / 2 - 24);
		this.collapsed = collapsed;
		this.#fold();
	}

	public disconnectedCallback(): void {
		if (!this.#opening && !this.isConnected && this.#panel !== undefined) {
			const panel = this.#panel;

			this.#panel = undefined;
			close(panel);
		}
	}

	public attributeChangedCallback(name: string): void {
		if (name === "label") {
			this.#panel?.api.setTitle(this.label);
		} else if (name === "closable") {
			this.#close.hidden = !this.hasAttribute("closable");
		} else if (name === "collapsed") {
			this.#collapse.setAttribute("icon", this.collapsed
				? "plus"
				: "minus");
			this.#collapse.setAttribute("label", this.collapsed
				? "Expand"
				: "Collapse");

			if (this.#panel !== undefined) {
				this.#fold();
				this.#save();
				this.dispatchEvent(new Event("app-collapse"));
			}
		} else {
			this.#size();
		}
	}

	// Put its window at `left`, `top`, kept where all of its bar can be reached.
	public moveTo(left: number, top: number): void {
		const floating = floatingOf(this.#panel);

		floating.position({
			"left": Math.max(0, Math.min(left, window.innerWidth - boxOf(floating).width)),
			"top": Math.max(0, Math.min(top, window.innerHeight - barHeight(floating)))
		});
	}

	// Show it, expanded, over the others.
	public toFront(): void {
		this.collapsed = false;
		this.#panel.api.setActive();
	}

	#askToClose(): void {
		if (this.hasAttribute("closable")) {
			this.dispatchEvent(new Event("app-close"));
		}
	}

	// Its window's size, by its `width` and its body's height. (with another beside it, the room is both's)
	#size(): void {
		if (this.#panel === undefined) {
			return;
		}

		const floating = floatingOf(this.#panel);
		const height = Number(this.getAttribute("body-height") ?? BODY_HEIGHT) + barHeight(floating);

		if (this.collapsed) {
			this.#expanded = height;
		}

		resize(floating, {
			"width": Number(this.getAttribute("width") ?? WIDTH),
			...!this.collapsed && { "height": height }
		});
	}

	// Down to its bar, and back.
	#fold(): void {
		const floating = floatingOf(this.#panel);
		const { height } = boxOf(floating);
		const bar = barHeight(floating);

		if (this.collapsed && height > bar) {
			this.#expanded = height;
			resize(floating, { "height": bar });
		} else if (!this.collapsed && height <= bar) {
			resize(floating, { "height": this.#expanded ?? BODY_HEIGHT + bar });
		}
	}

	// What it says of itself, after what became of its window. (those grouped in one are collapsed together)
	#follow(byHand: boolean): void {
		if (this.#panel === undefined) {
			return;
		}

		const floating = floatingOf(this.#panel);

		this.collapsed = boxOf(floating).height <= barHeight(floating);

		if (byHand) {
			this.#save();
		}
	}

	#save(): void {
		const box = boxOf(floatingOf(this.#panel));

		saveState(this.storageKey, {
			...box,
			"height": this.collapsed
				? this.#expanded ?? box.height
				: box.height,
			"collapsed": this.collapsed
		});
	}
}

if (customElements.get("app-window") === undefined) {
	customElements.define("app-window", AppWindow);
}

// `<app-window>` from its options, slots and handlers (theme/component).
export const appWindow = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "app-window": AppWindow }
}
