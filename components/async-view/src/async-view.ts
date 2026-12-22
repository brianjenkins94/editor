import { component } from "theme/component";
import "theme/components/callout";
import "theme/components/icon";
import "theme/components/spinner";

// What it takes and fires: its custom-elements.json and `asyncView()`'s options are made from this.
export const definition = {
	"tag": "async-view",
	"description": "What's loading, what failed, that there's nothing, or what came.",
	"attributes": {
		"busy": "It's on its way: a spinner, over what's here already.",
		"problem": "What went wrong, which is said whatever else is set.",
		"empty": "What's said when nothing came: set only then.",
		"about": "More about there being nothing, where that's all a page has: what will come here, or where it went.",
		"icon": "The icon over both, by its name in theme/icons: an inbox unless set."
	},
	"slots": {
		"": "What came."
	},
	"events": {}
} as const;

// (what it says goes before what it's given, which stays its own children, so a framework keeps drawing them)
export class AsyncView extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	#said: HTMLElement | undefined;

	public connectedCallback(): void {
		this.classList.add("wa-stack");
		this.#show();
	}

	public attributeChangedCallback(): void {
		if (this.isConnected) {
			this.#show();
		}
	}

	#show(): void {
		this.#said?.remove();
		this.#said = this.#say();
		this.setAttribute("aria-busy", String(this.hasAttribute("busy")));

		if (this.#said !== undefined) {
			this.prepend(this.#said);
		}
	}

	#say(): HTMLElement | undefined {
		const problem = this.getAttribute("problem") ?? "";
		const empty = this.getAttribute("empty") ?? "";
		const about = this.getAttribute("about") ?? "";

		if (problem !== "") {
			const callout = document.createElement("wa-callout");

			callout.setAttribute("variant", "danger");
			callout.setAttribute("role", "alert");
			callout.textContent = problem;

			return callout;
		}

		if (this.hasAttribute("busy")) {
			return document.createElement("wa-spinner");
		}

		if (empty !== "" && about !== "") {
			const page = document.createElement("div");
			const icon = document.createElement("wa-icon");
			const heading = document.createElement("p");
			const more = document.createElement("p");

			page.className = "wa-stack wa-align-items-center wa-text-center";
			icon.className = "wa-color-text-quiet wa-font-size-3xl";
			icon.setAttribute("name", this.getAttribute("icon") ?? "inbox");
			heading.className = "wa-heading-l";
			heading.textContent = empty;
			more.className = "wa-caption-m";
			more.textContent = about;
			page.append(icon, heading, more);

			return page;
		}

		if (empty !== "") {
			const line = document.createElement("p");

			line.className = "wa-color-text-quiet";
			line.textContent = empty;

			return line;
		}

		return undefined;
	}
}

if (customElements.get("async-view") === undefined) {
	customElements.define("async-view", AsyncView);
}

// `<async-view>` from its options and handlers (theme/component).
export const asyncView = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "async-view": AsyncView }
}
