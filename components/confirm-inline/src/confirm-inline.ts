import { actionCallout } from "@brianjenkins94/action-callout";
import { inlineForm } from "@brianjenkins94/inline-form";
import { statusLine } from "@brianjenkins94/status-line";
import { component } from "theme/component";
import "theme/components/button";

// What it takes and fires: its custom-elements.json and `confirmInline()`'s options are made from this.
export const definition = {
	"tag": "confirm-inline",
	"description": "An action that asks first, in place.",
	"attributes": {
		"label": "What the button that asks says.",
		"message": "What going ahead does.",
		"action": "What the button that goes ahead says.",
		"reason": "What it asks for in a field, such as why: it goes ahead only with that said.",
		"problem": "Why it didn't go ahead, under it.",
		"variant": "The color of both, as wa-button's: danger unless set.",
		"disabled": "Can't be asked for. What's being asked already isn't touched.",
		"open": "It's asking (reflected).",
		"busy": "It's going ahead. Taken away, it's done, and stops asking."
	},
	"slots": {},
	"events": {
		"confirm": "It's to go ahead: the event's detail is the reason, where it asks for one."
	}
} as const;

export class ConfirmInline extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	readonly #ask = document.createElement("wa-button");
	readonly #problem = statusLine({ "variant": "danger" });

	public constructor() {
		super();
		this.#ask.setAttribute("size", "s");
		this.#ask.setAttribute("appearance", "plain");
		this.#ask.addEventListener("click", () => this.setAttribute("open", ""));
	}

	public connectedCallback(): void {
		this.#show();
	}

	public attributeChangedCallback(name: string, _before: string | null, value: string | null): void {
		if (name === "busy" && value === null) {
			this.removeAttribute("open");
		}

		if (name === "problem") {
			this.#problem.setAttribute("text", value ?? "");
		} else if (name === "disabled") {
			this.#ask.toggleAttribute(name, value !== null);
		} else if (this.isConnected && name !== "busy") {
			this.#show();
		}
	}

	#show(): void {
		const variant = this.getAttribute("variant") ?? "danger";

		this.#ask.textContent = this.getAttribute("label") ?? "";
		this.#ask.setAttribute("variant", variant);
		this.replaceChildren(this.hasAttribute("open")
			? this.#question(variant)
			: this.#ask, this.#problem);
	}

	#question(variant: string): HTMLElement {
		const reason = this.getAttribute("reason");
		const action = this.getAttribute("action") ?? "";
		const cancel = { "value": "cancel", "label": "Cancel", "appearance": "plain" };
		const callout = actionCallout({
			"label": this.getAttribute("message") ?? "",
			"variant": variant,
			"children": reason === null
				? []
				: [
						inlineForm({
							"label": reason,
							"action": action,
							"variant": variant,
							"onSend": (event) => {
								(event.target as HTMLElement).setAttribute("busy", "");
								this.dispatchEvent(new CustomEvent("confirm", { "detail": (event as CustomEvent<string>).detail }));
							}
						})
					],
			"onChoose": (event) => {
				if ((event as CustomEvent<string>).detail === "cancel") {
					this.removeAttribute("open");
				} else {
					this.dispatchEvent(new CustomEvent("confirm"));
				}
			}
		});

		callout.choices = reason === null
			? [{ "value": "confirm", "label": action, "variant": variant }, cancel]
			: [cancel];

		return callout;
	}
}

if (customElements.get("confirm-inline") === undefined) {
	customElements.define("confirm-inline", ConfirmInline);
}

// `<confirm-inline>` from its options and handlers (theme/component).
export const confirmInline = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "confirm-inline": ConfirmInline }
}
