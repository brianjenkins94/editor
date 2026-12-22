import { component } from "theme/component";
import "@brianjenkins94/status-line";
import "theme/components/button";
import "theme/components/input";
import "theme/components/textarea";

// What it takes and fires: its custom-elements.json and `inlineForm()`'s options are made from this.
export const definition = {
	"tag": "inline-form",
	"description": "A field and the button that sends it.",
	"attributes": {
		"label": "What the field is for, above it.",
		"label-hidden": "Its label is only said, not shown: what's around it says it.",
		"placeholder": "What's in the field while it's empty.",
		"value": "What the field holds: also a property, which is what it holds now.",
		"type": "What's typed, as wa-input's: text unless set, or email.",
		"autocomplete": "What a browser may fill it in with, as an input's: one-time-code, email.",
		"verbatim": "A name or an address: nothing in it is corrected, capitalized or spell-checked.",
		"multiline": "The field takes more than one line, Enter a new one, and the button is under it.",
		"action": "What the button says. With none, there's no button: Enter sends it.",
		"variant": "The button's, as wa-button's: brand unless set.",
		"disabled": "Nothing can be sent now, whatever's in the field.",
		"busy": "What was sent is being worked on: a spinner on the button, and nothing more is sent.",
		"problem": "What went wrong, under them."
	},
	"slots": {},
	"events": {
		"send": "Its button was clicked, or Enter pressed: the event's detail is what the field holds, its ends trimmed. Never empty."
	}
} as const;

export class InlineForm extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #form = document.createElement("form");
	readonly #row = document.createElement("div");
	#field: HTMLElement & { "value": string } = document.createElement("wa-input");
	readonly #button = document.createElement("wa-button");
	readonly #problem = document.createElement("status-line");

	public constructor() {
		super();

		this.#form.className = "wa-stack wa-gap-xs";
		this.#row.append(this.#field, this.#button);
		this.#form.append(this.#row, this.#problem);
		this.#button.setAttribute("size", "s");
		this.#button.setAttribute("type", "submit");
		this.#problem.setAttribute("variant", "danger");
		this.#row.addEventListener("input", () => this.#enable());
		this.#form.addEventListener("submit", (event) => {
			const value = this.value.trim();

			event.preventDefault();
			event.stopPropagation();

			if (value !== "" && !this.hasAttribute("busy") && !this.hasAttribute("disabled")) {
				this.dispatchEvent(new CustomEvent("send", { "detail": value }));
			}
		});
	}

	public get value(): string {
		return this.#field.value ?? "";
	}

	public set value(value: string) {
		this.#field.value = value;
		this.#enable();
	}

	public connectedCallback(): void {
		if (this.#form.parentNode !== this) {
			this.append(this.#form);
			this.#show();
		}
	}

	public attributeChangedCallback(name: string, _before: string | null, value: string | null): void {
		if (name === "value") {
			this.value = value ?? "";

			return;
		}

		if (name === "multiline") {
			const before = this.#field;

			this.#field = document.createElement(value === null
				? "wa-input"
				: "wa-textarea");
			this.#field.value = before.value ?? "";
			before.replaceWith(this.#field);
		}

		this.#show();
	}

	#show(): void {
		const label = this.getAttribute("label") ?? "";
		const verbatim = this.hasAttribute("verbatim");
		const multiline = this.hasAttribute("multiline");
		const field = {
			"size": "s",
			"aria-label": label,
			"label": this.hasAttribute("label-hidden")
				? ""
				: label,
			"placeholder": this.getAttribute("placeholder") ?? "",
			"autocapitalize": verbatim
				? "off"
				: "sentences",
			"autocorrect": verbatim
				? "off"
				: "on",
			...multiline
				? { "rows": "2", "resize": "vertical" }
				: { "type": this.getAttribute("type") ?? "text" },
			"autocomplete": this.getAttribute("autocomplete") ?? ""
		};

		for (const [name, value] of Object.entries(field)) {
			this.#field.setAttribute(name, value);
		}

		this.#field.spellcheck = !verbatim;
		if (!this.hasAttribute("action")) {
			this.#button.remove();
		} else if (this.#button.parentNode === null) {
			this.#row.append(this.#button);
		}

		this.#row.className = multiline || !this.hasAttribute("action")
			? "wa-stack wa-gap-xs"
			: "wa-flank:end wa-gap-xs wa-align-items-end";
		this.#button.textContent = this.getAttribute("action") ?? "";
		this.#button.setAttribute("variant", this.getAttribute("variant") ?? "brand");
		this.#button.toggleAttribute("loading", this.hasAttribute("busy"));
		this.#problem.setAttribute("text", this.getAttribute("problem") ?? "");
		this.#enable();
	}

	#enable(): void {
		this.#button.toggleAttribute("disabled", this.hasAttribute("disabled") || this.value.trim() === "");
	}
}

if (customElements.get("inline-form") === undefined) {
	customElements.define("inline-form", InlineForm);
}

// `<inline-form>` from its options and handlers (theme/component).
export const inlineForm = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "inline-form": InlineForm }
}
