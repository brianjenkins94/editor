/**
 * @brianjenkins94/app-window — `<app-window>`, a movable, collapsible window (D-64, D-67):
 * icon-buttons in a frame of its own, and `appWindow()`, the same as a function. Bundled as it publishes, what it
 * imports of the theme's with it.
 *
 *     <app-window label="Preview" storage-key="preview" closable>
 *       <div slot="header-actions">…</div>
 *       <div>the body</div>
 *     </app-window>
 *
 *     appWindow({ "label": "Preview", "storageKey": "preview", "headerActions": [toolbar], "children": [body], "onClose": close });
 *
 * Light DOM, not a shadow root, so utilities and a use-site override cascade into it, and any framework can
 * render it: it adds its own chrome (the title, its drag handle; the collapse and close controls) as children and never
 * moves the ones it's given, so Preact's or React's nodes stay where they put them. A grid places everything: the
 * chrome and `slot="header-actions"` children in the header row, the rest in the body, one over another.
 *
 * Its attributes, slots and events are `definition`'s; `initial-left` / `initial-top` are also properties, for code that
 * sets them before it's connected. Tokens: `--app-window-z`, `--app-window-padding`, `--app-window-body-height` (what
 * `body-height` sets). Its controls are icon-buttons, so it needs Web Awesome (D-68); its frame reads Web Awesome's
 * tokens' defaults where its theme isn't loaded.
 */
import { component } from "theme/component";
import { recipe } from "theme/stitches";
import "@brianjenkins94/icon-button";

/** What it takes and fires: its custom-elements.json and `appWindow()`'s options are made from this. */
export const definition = {
	"tag": "app-window",
	"description": "A movable, collapsible window: drag it by its title.",
	"attributes": {
		"label": "Its title.",
		"closable": "Shows a close control, which fires app-close.",
		"collapsed": "Only its title bar shows (reflected).",
		"width": "Its width, in px.",
		"body-height": "Its body's height, in px.",
		"storage-key": "Keeps its place, and whether it's collapsed, under this key.",
		"initial-left": "Where it opens with no place saved: px from the left (default: centred).",
		"initial-top": "Where it opens with no place saved: px from the top (default: centred)."
	},
	"slots": {
		"header-actions": "Controls in its title bar, before its own.",
		"": "Its body: one element (the window gives it its size; more than one are laid one over another)."
	},
	"events": {
		"app-close": "Its close control was clicked.",
		"app-collapse": "It was collapsed or expanded."
	}
} as const;

// Its bar over its body, whatever order they're given in, and the body's children one over another.
const frame = recipe({
	"position": "fixed",
	"zIndex": "var(--app-window-z, 2147483000)",
	"maxWidth": "calc(100vw - var(--wa-space-m))",
	"maxHeight": "calc(100vh - var(--wa-space-m))",
	"display": "grid",
	"grid": "auto var(--app-window-body-height, minmax(0, 1fr)) / minmax(0, 1fr) auto auto",
	"boxSizing": "border-box",
	"overflow": "hidden",
	"background": "var(--wa-color-surface-raised)",
	"border": "var(--wa-panel-border-width) var(--wa-panel-border-style) var(--wa-color-surface-border)",
	"borderRadius": "var(--wa-panel-border-radius)",
	"boxShadow": "var(--wa-shadow-l)",
	"& > *": { "padding": "var(--wa-space-2xs)", "borderBottom": "var(--wa-border-width-s) var(--wa-border-style) var(--wa-color-surface-border)" },
	"& > :not([slot], [data-bar])": {
		"gridArea": "2 / 1 / 3 / -1",
		"minHeight": 0,
		"padding": "var(--app-window-padding, var(--wa-space-s))",
		"border": 0,
		"overflow": "hidden"
	},
	// (all the room the bar has is the title's, to drag it by)
	"& > [data-bar=title]": {
		"gridArea": "1 / 1",
		"alignContent": "center",
		"padding": "var(--wa-space-2xs) var(--wa-space-s)",
		"cursor": "grab",
		"userSelect": "none",
		"touchAction": "none"
	},
	"& > [data-bar=controls]": { "gridArea": "1 / 3" },
	// Collapsed, the body's row is nothing and the frame clips it, whatever display its content is given.
	"&[collapsed]": { "gridTemplateRows": "auto 0" }
});

interface Persisted { "left"?: number; "top"?: number; "collapsed"?: boolean }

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

function saveState(key: string | null, patch: Persisted): void {
	try {
		if (key !== null) {
			localStorage.setItem(STORE + key, JSON.stringify({
				...loadState(key),
				...patch
			}));
		}
	} catch {
		/* private mode / disabled */
	}
}

export class AppWindow extends HTMLElement {
	public static observedAttributes = [
		"label",
		"closable",
		"collapsed",
		"width",
		"body-height"
	];

	/** Where it opens when it has no place of its own saved. Default: centred. */
	public "initialLeft"?: number;
	public "initialTop"?: number;

	readonly #title = document.createElement("span");
	readonly #controls = document.createElement("div");
	readonly #collapse = document.createElement("icon-button");
	readonly #close = document.createElement("icon-button");
	#placed = false;

	public constructor() {
		super();
		this.#title.className = "app-window-title wa-text-truncate wa-font-weight-semibold";
		this.#title.dataset["bar"] = "title";
		this.#controls.className = "app-window-controls wa-cluster wa-flex-nowrap wa-gap-3xs";
		this.#controls.dataset["bar"] = "controls";

		this.#collapse.setAttribute("icon", "minus");
		this.#collapse.setAttribute("label", "Collapse");
		this.#close.hidden = true;
		this.#close.setAttribute("icon", "x");
		this.#close.setAttribute("label", "Close");
		this.#close.addEventListener("click", () => this.dispatchEvent(new Event("app-close")));
		this.#collapse.addEventListener("click", () => {
			this.collapsed = !this.collapsed;
		});
		this.#title.addEventListener("pointerdown", (event) => {
			this.#drag(event);
		});
		this.#controls.append(this.#collapse, this.#close);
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

	public connectedCallback(): void {
		this.classList.add(frame());

		if (this.#title.parentNode !== this) {
			this.prepend(this.#title, this.#controls);
		}

		if (!this.#placed) {
			const state = loadState(this.storageKey);

			this.#placed = true;
			this.collapsed = state.collapsed ?? this.collapsed;
			const initial = (name: string, property?: number) => property ?? (this.hasAttribute(name)
				? Number(this.getAttribute(name))
				: undefined);

			this.moveTo(state.left ?? initial("initial-left", this.initialLeft) ?? (window.innerWidth - this.offsetWidth) / 2, state.top ?? initial("initial-top", this.initialTop) ?? (window.innerHeight - this.offsetHeight) / 2 - 24);
		}
	}

	public attributeChangedCallback(name: string): void {
		if (name === "label") {
			this.#title.textContent = this.label;
			this.#title.title = this.label;
		} else if (name === "closable") {
			this.#close.hidden = !this.hasAttribute("closable");
		} else if (name === "width" || name === "body-height") {
			this.#size();
		} else {
			this.#collapse.setAttribute("icon", this.collapsed
				? "plus"
				: "minus");
			this.#collapse.setAttribute("label", this.collapsed
				? "Expand"
				: "Collapse");

			if (this.#placed) {
				saveState(this.storageKey, { "collapsed": this.collapsed });
				this.dispatchEvent(new Event("app-collapse"));
			}
		}
	}

	/* eslint-disable webawesome/no-inline-styles -- a window's place and size: per-instance geometry, dragged, saved or given */
	/** Put it at `left`, `top`, kept on screen. */
	public moveTo(left: number, top: number): void {
		this.style.left = Math.max(4, Math.min(left, window.innerWidth - this.offsetWidth - 4)) + "px";
		this.style.top = Math.max(4, Math.min(top, window.innerHeight - 40)) + "px";
	}

	// Its `width` and its body's height (`body-height`), in px: the body's row is that tall, so what's in it has a definite
	// height to measure (an iframe does, at boot).
	#size(): void {
		this.style.width = this.hasAttribute("width")
			? this.getAttribute("width") + "px"
			: "";
		this.style.setProperty("--app-window-body-height", this.hasAttribute("body-height")
			? this.getAttribute("body-height") + "px"
			: null);
	}
	/* eslint-enable webawesome/no-inline-styles */

	// Drag by the title. Pointer capture keeps the gesture even when the cursor outruns it.
	#drag(event: PointerEvent): void {
		if (event.button !== 0) {
			return;
		}

		const rect = this.getBoundingClientRect();
		const offsetX = event.clientX - rect.left;
		const offsetY = event.clientY - rect.top;
		const title = this.#title;

		title.setPointerCapture(event.pointerId);

		const move = (moving: PointerEvent): void => {
			this.moveTo(moving.clientX - offsetX, moving.clientY - offsetY);
		};

		const up = (): void => {
			title.removeEventListener("pointermove", move);
			title.removeEventListener("pointerup", up);
			saveState(this.storageKey, {
				"left": Number.parseInt(this.style.left, 10),
				"top": Number.parseInt(this.style.top, 10)
			});
		};

		title.addEventListener("pointermove", move);
		title.addEventListener("pointerup", up);
	}
}

if (customElements.get("app-window") === undefined) {
	customElements.define("app-window", AppWindow);
}

/** `<app-window>` from its options, slots and handlers (theme/component). */
export const appWindow = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "app-window": AppWindow }
}
