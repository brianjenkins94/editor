import { component } from "theme/component";
import { listRow, pathText } from "theme/styles/components";
import "theme/components/badge";
import "theme/components/button";
import "theme/components/checkbox";

// What it takes and fires: its custom-elements.json and `fileRow()`'s options are made from this.
export const definition = {
	"tag": "file-row",
	"description": "A changed file in a list.",
	"attributes": {
		"path": "The file's path, cut short from its start.",
		"change": "How it changed, as git says it: A added, M modified, D deleted.",
		"picked": "How much of it is picked: all, some, or none unless set.",
		"current": "It's the one that's open."
	},
	"slots": {},
	"events": {
		"pick": "Its box was clicked: the event's detail is whether it's picked.",
		"open": "It was clicked, to be opened.",
		"discard": "Discard was clicked, and clicked again to be sure."
	}
} as const;

const VARIANTS = { "A": "success", "M": "warning", "D": "danger" };

// (how long Discard waits for its second click)
const SURE_MS = 3000;

export class FileRow extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #box = document.createElement("wa-checkbox");
	readonly #change = document.createElement("wa-badge");
	readonly #path = document.createElement("bdi");
	readonly #name = document.createElement("span");
	readonly #discard = document.createElement("wa-button");
	#sure: ReturnType<typeof setTimeout> | undefined;

	public constructor() {
		super();
		this.#change.setAttribute("appearance", "filled");
		this.#path.dir = "ltr";
		this.#name.className = "wa-text-truncate " + pathText().className;
		this.#name.append(this.#path);
		this.#discard.dataset["onHover"] = "";
		this.#discard.setAttribute("size", "s");
		this.#discard.setAttribute("appearance", "plain");
		this.#discard.setAttribute("variant", "danger");
		this.#discard.setAttribute("aria-label", "Discard changes");
		this.#discard.title = "Discard changes";
		this.#ask(false);

		this.#box.addEventListener("change", (event) => {
			event.stopPropagation();
			this.dispatchEvent(new CustomEvent("pick", { "detail": this.#box.checked }));
		});
		this.#discard.addEventListener("click", () => {
			if (this.#sure === undefined) {
				this.#ask(true);
			} else {
				this.#ask(false);
				this.dispatchEvent(new CustomEvent("discard"));
			}
		});
		this.addEventListener("click", ({ target }) => {
			if (!this.#box.contains(target as Node) && !this.#discard.contains(target as Node)) {
				this.dispatchEvent(new CustomEvent("open"));
			}
		});
	}

	public connectedCallback(): void {
		if (this.#box.parentNode !== this) {
			this.classList.add("wa-cluster", "wa-flex-nowrap", "wa-gap-xs", "wa-font-size-s", listRow().className);
			this.append(this.#box, this.#change, this.#name, this.#discard);
		}
	}

	public disconnectedCallback(): void {
		this.#ask(false);
	}

	public attributeChangedCallback(): void {
		const path = this.getAttribute("path") ?? "";
		const change = this.getAttribute("change") ?? "";
		const picked = this.getAttribute("picked") ?? "none";

		this.#path.textContent = path;
		this.#name.title = path;
		this.#change.textContent = change;
		this.#change.setAttribute("variant", VARIANTS[change] ?? "neutral");
		this.#box.setAttribute("aria-label", "Pick " + path);
		// (a box that's checked shows its tick, partly or not)
		this.#box.checked = picked === "all";
		this.#box.indeterminate = picked === "some";
		this.setAttribute("aria-current", String(this.hasAttribute("current")));
	}

	// Asked for once more, for a while: on view all of it, wherever the pointer is.
	#ask(sure: boolean): void {
		clearTimeout(this.#sure);
		this.#sure = sure
			? setTimeout(() => this.#ask(false), SURE_MS)
			: undefined;
		this.#discard.toggleAttribute("data-on-hover", !sure);
		this.#discard.textContent = sure
			? "Discard?"
			: "⨯";
	}
}

if (customElements.get("file-row") === undefined) {
	customElements.define("file-row", FileRow);
}

// `<file-row>` from its options and handlers (theme/component).
export const fileRow = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "file-row": FileRow }
}
