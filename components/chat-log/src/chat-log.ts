import { iconButton } from "@brianjenkins94/icon-button";
import { component } from "theme/component";
import { conversation } from "theme/styles/components";

// What it takes and fires: its custom-elements.json and `chatLog()`'s options are made from this.
export const definition = {
	"tag": "chat-log",
	"description": "A conversation that stays at its end as more is said, unless its reader has gone back up.",
	"attributes": {
		"label": "Whose conversation it is, for who can't see it."
	},
	"slots": {
		"": "What was said, oldest first: chat-messages, and marker-lines between them. More can come, at either end."
	},
	"events": {}
} as const;

// (near enough its end that its reader is at it)
const NEAR = 24;

export class ChatLog extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #newest = iconButton({ "icon": "arrow-down", "label": "The newest" });
	readonly #sizes = new ResizeObserver(() => { this.#follow(); });
	readonly #watch = new MutationObserver(() => { this.#follow(); });
	#isAtEnd = true;
	#at = 0;

	public constructor() {
		super();
		this.#newest.dataset["newest"] = "";
		this.#newest.className = "wa-align-self-center";
		this.#newest.addEventListener("click", () => {
			this.#isAtEnd = true;
			this.#follow();
		});
		this.addEventListener("scroll", () => {
			// (its end also moves away as what's said grows, and that isn't its reader going up)
			if (this.scrollHeight - this.scrollTop - this.clientHeight < NEAR) {
				this.#isAtEnd = true;
			} else if (this.scrollTop < this.#at) {
				this.#isAtEnd = false;
			}

			this.#at = this.scrollTop;
			this.#newest.hidden = this.#isAtEnd;
		});
	}

	public connectedCallback(): void {
		this.setAttribute("role", "log");
		this.tabIndex = 0;
		this.classList.add("wa-stack", "wa-flex-nowrap", "wa-gap-m", conversation().className);
		this.#sizes.observe(this);
		this.#watch.observe(this, { "childList": true, "subtree": true, "characterData": true });
		this.#follow();
	}

	public disconnectedCallback(): void {
		this.#sizes.disconnect();
		this.#watch.disconnect();
	}

	public attributeChangedCallback(): void {
		this.setAttribute("aria-label", this.getAttribute("label") ?? "");
	}

	#follow(): void {
		if (this.lastElementChild !== this.#newest) {
			this.append(this.#newest);
		}

		// (what is said can grow after it comes, as its picture or its code does)
		for (const said of this.children) {
			this.#sizes.observe(said);
		}

		this.#newest.hidden = this.#isAtEnd;

		if (this.#isAtEnd) {
			this.scrollTop = this.scrollHeight;
		}
	}
}

if (customElements.get("chat-log") === undefined) {
	customElements.define("chat-log", ChatLog);
}

// `<chat-log>` from its options (theme/component).
export const chatLog = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "chat-log": ChatLog }
}
