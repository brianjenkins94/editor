import { inlineForm } from "@brianjenkins94/inline-form";
import { component } from "theme/component";
import { browserFrame as frame } from "theme/styles/components";

// What it takes and fires: its custom-elements.json and `browserFrame()`'s options are made from this. (what a page is
// given as it loads comes before where it loads from)
export const definition = {
	"tag": "browser-frame",
	"description": "A page under its address, and what's docked under it.",
	"attributes": {
		"label": "What the page is, for who can't see it.",
		"name": "The page's window.name.",
		"allow": "What the page may do, as an iframe's.",
		"src": "Where the page is. Set again, it's loaded again.",
		"address": "What the address bar says. With none, there's no bar."
	},
	"slots": {
		"": "What's docked under the page, like its DevTools."
	},
	"events": {
		"go": "An address was typed, and Enter pressed: the event's detail is what was typed, for the caller to make a `src` of.",
		"arrive": "Its page loaded, wherever it went: a caller that can read where says so in `address`."
	}
} as const;

export class BrowserFrame extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #page = document.createElement("iframe");
	readonly #bar = inlineForm({ "label": "Address", "labelHidden": true, "verbatim": true });

	public constructor() {
		super();
		this.#page.dataset["page"] = "";
		this.#page.addEventListener("load", () => {
			this.dispatchEvent(new CustomEvent("arrive"));
		});
		this.#bar.addEventListener("send", (event) => {
			event.stopPropagation();
			this.dispatchEvent(new CustomEvent("go", { "detail": (event as CustomEvent<string>).detail }));
		});
	}

	// Its page's iframe.
	public get page(): HTMLIFrameElement {
		return this.#page;
	}

	// (its own go before what it's given and are never moved: an iframe that's moved loads again)
	public connectedCallback(): void {
		this.classList.add(frame().className, "wa-stack", "wa-gap-0");

		if (this.#page.parentNode !== this) {
			this.prepend(this.#page);
		}

		this.#showBar();
	}

	public attributeChangedCallback(name: string, _before: string | null, value: string | null): void {
		if (name === "address") {
			this.#bar.setAttribute("value", value ?? "");
			this.#showBar();
		} else if (name === "label") {
			this.#page.title = value ?? "";
		} else if (value === null) {
			this.#page.removeAttribute(name);
		} else {
			this.#page.setAttribute(name, value);
		}
	}

	#showBar(): void {
		if (!this.hasAttribute("address")) {
			this.#bar.remove();
		} else if (this.isConnected && this.#bar.parentNode !== this) {
			this.prepend(this.#bar);
		}
	}
}

if (customElements.get("browser-frame") === undefined) {
	customElements.define("browser-frame", BrowserFrame);
}

// `<browser-frame>` from its options and handlers (theme/component).
export const browserFrame = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "browser-frame": BrowserFrame }
}
