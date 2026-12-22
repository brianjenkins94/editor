import { component } from "theme/component";
import "@brianjenkins94/icon-button";
import "theme/components/radio";
import "theme/components/radio-group";

// What it takes and fires: its custom-elements.json and `paneTabs()`'s options are made from this.
export const definition = {
	"tag": "pane-tabs",
	"description": "Which view a pane shows, and of which run.",
	"attributes": {
		"view": "The view that's shown, by its id.",
		"run": "The run that's shown, by its id."
	},
	"slots": {},
	"events": {
		"view": "Another view was chosen: the event's detail is its id.",
		"run": "Another run was chosen: the event's detail is its id."
	}
} as const;

export interface View {
	"id": string;
	"label": string;
	"title"?: string;
	"disabled"?: boolean;
}

export interface Run {
	"id": string;
	"title": string;
	// How it ended. With none, it's still going, or nobody knows.
	"state"?: "crashed" | "ran" | "stopped";
}

const VARIANTS = { "crashed": "danger", "ran": "brand", "stopped": "warning" };

export class PaneTabs extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #group = document.createElement("wa-radio-group");
	readonly #balls = document.createElement("div");
	#views: View[] = [];
	#runs: Run[] = [];

	public constructor() {
		super();

		this.#group.setAttribute("orientation", "horizontal");
		this.#group.setAttribute("size", "s");
		// (not its label, which takes room even where it's hidden)
		this.#group.setAttribute("aria-label", "View");
		this.#balls.className = "wa-cluster wa-flex-nowrap wa-gap-0";
		this.#balls.setAttribute("role", "group");
		this.#balls.setAttribute("aria-label", "Runs");
		this.#group.addEventListener("change", (event) => {
			event.stopPropagation();
			this.dispatchEvent(new CustomEvent("view", { "detail": this.#group.value }));
		});
	}

	public connectedCallback(): void {
		this.classList.add("wa-split", "wa-flex-nowrap", "wa-gap-s");

		if (this.#group.parentNode !== this) {
			this.append(this.#group, this.#balls);
		}
	}

	public attributeChangedCallback(name: string): void {
		if (name === "view") {
			this.#group.value = this.getAttribute("view");
		} else {
			this.#mark();
		}
	}

	public get views(): View[] {
		return this.#views;
	}

	// (the same ones again are left as they are, so choosing one with the arrow keys keeps the focus on it)
	public set views(views: View[]) {
		if (JSON.stringify(views) === JSON.stringify(this.#views)) {
			return;
		}

		this.#views = views;

		for (const each of this.#group.querySelectorAll("wa-radio")) {
			each.remove();
		}

		this.#group.hidden = views.length === 0;
		this.#group.append(...views.map(function(view) {
			const radio = document.createElement("wa-radio");

			radio.setAttribute("appearance", "button");
			radio.setAttribute("value", view.id);
			radio.toggleAttribute("disabled", view.disabled === true);
			radio.title = view.title ?? "";
			radio.textContent = view.label;

			return radio;
		}));
	}

	public get runs(): Run[] {
		return this.#runs;
	}

	public set runs(runs: Run[]) {
		if (JSON.stringify(runs) === JSON.stringify(this.#runs)) {
			return;
		}

		this.#runs = runs;
		this.#balls.replaceChildren(...runs.map((run) => {
			const ball = document.createElement("icon-button");

			ball.dataset["run"] = run.id;
			ball.setAttribute("label", run.title);
			ball.setAttribute("variant", VARIANTS[run.state] ?? "neutral");
			ball.addEventListener("click", () => {
				if (run.id !== this.getAttribute("run")) {
					this.dispatchEvent(new CustomEvent("run", { "detail": run.id }));
				}
			});

			return ball;
		}));
		this.#mark();
	}

	#mark(): void {
		for (const ball of this.#balls.querySelectorAll("icon-button")) {
			const shown = ball.dataset["run"] === this.getAttribute("run");

			ball.setAttribute("icon", shown
				? "circle-dot"
				: "circle");
			ball.setAttribute("aria-current", String(shown));
		}
	}
}

if (customElements.get("pane-tabs") === undefined) {
	customElements.define("pane-tabs", PaneTabs);
}

// `<pane-tabs>` from its options and handlers (theme/component).
export const paneTabs = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "pane-tabs": PaneTabs }
}
