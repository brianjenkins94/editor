import type { Side } from "./side-by-side";
import { component } from "theme/component";

// What it takes and fires: its custom-elements.json and `diffView()`'s options are made from this. What it shows is data,
// its `change` property.
export const definition = {
	"tag": "diff-view",
	"description": "A change side by side, picked line by line.",
	"attributes": {
		"name": "The file's name: its ending says how its code is colored."
	},
	"slots": {},
	"events": {
		"pick": "A line or a change was picked or left out: the event's detail is every row left out now, by its place in `change.rows`.",
		"discard": "A change is to be discarded: the event's detail is its rows."
	}
} as const;

// A row of the two sides: the line each has there, from 1, and none on a side that has nothing beside the other's.
export interface DiffRow { "type": "ctx" | "add" | "del" | "mod"; "leftNo"?: number; "rightNo"?: number }

export interface DiffChange { "before": string; "after": string; "rows": DiffRow[]; "leftOut"?: number[] }

const LANGUAGES: [RegExp, string][] = [
	[/\.[jt]sx$/u, "tsx"],
	[/\.[cm]?ts$/u, "typescript"],
	[/\.[cm]?js$/u, "javascript"],
	[/\.json$/u, "json"],
	[/\.css$/u, "css"],
	[/\.html$/u, "html"],
	[/\.md$/u, "markdown"]
];

const languageOf = (name: string) => LANGUAGES.find(([ending]) => ending.test(name))?.[1] ?? "txt";

// (as many of what didn't change as are shown beside what did)
const KEPT = 3;

function plainLine(text: string, variant = "neutral") {
	const line = document.createElement("div");

	line.className = `sxs-code sxs-changed wa-${variant}`;
	line.textContent = text;

	return line;
}

// The change as text, a line under a line, where its code can't be colored.
function plain({ before, after, rows }: DiffChange): HTMLElement {
	const [left, right] = [
		before.split("\n"),
		after.split("\n")
	];
	const near = (at: number) => rows.slice(Math.max(0, at - KEPT), at + KEPT + 1).some(({ type }) => type !== "ctx");
	const diff = document.createElement("div");
	let skipped = 0;

	const skip = () => {
		if (skipped > 0) {
			diff.append(plainLine(`⋯ ${String(skipped)} unchanged`));
			skipped = 0;
		}
	};

	diff.className = "sxs-plain wa-font-size-xs";

	for (const [at, { type, leftNo, rightNo }] of rows.entries()) {
		if (type === "ctx" && !near(at)) {
			skipped += 1;
		} else {
			skip();

			if (type === "ctx") {
				diff.append(plainLine(" " + right[rightNo - 1]));
			}

			if (type === "del" || type === "mod") {
				diff.append(plainLine("-" + left[leftNo - 1], "danger"));
			}

			if (type === "add" || type === "mod") {
				diff.append(plainLine("+" + right[rightNo - 1], "success"));
			}
		}
	}

	skip();

	return diff;
}

export class DiffView extends HTMLElement {
	public static observedAttributes = Object.keys(definition.attributes);

	#change: DiffChange | undefined;
	#side: Side | undefined;
	#asked = 0;
	readonly #scheme = matchMedia("(prefers-color-scheme: dark)");
	readonly #again = () => { void this.#show(); };
	#dark = false;
	readonly #modes = new MutationObserver(() => { this.#mode(); });
	readonly #mode = () => {
		const dark = this.#isDark();

		if (dark !== this.#dark) {
			this.#dark = dark;
			this.#again();
		}
	};

	public get change(): DiffChange | undefined {
		return this.#change;
	}

	public set change(change: DiffChange | undefined) {
		this.#change = change;
		this.#again();
	}

	public connectedCallback(): void {
		this.#scheme.addEventListener("change", this.#mode);

		for (let around = this.parentElement; around !== null; around = around.parentElement) {
			this.#modes.observe(around, {
				"attributes": true,
				"attributeFilter": ["class"]
			});
		}

		this.#dark = this.#isDark();
		this.#again();
	}

	public disconnectedCallback(): void {
		this.#scheme.removeEventListener("change", this.#mode);
		this.#modes.disconnect();
		this.#clear();
	}

	public attributeChangedCallback(): void {
		this.#again();
	}

	// As what it's in is, by Web Awesome's mode class, which can differ from the system: a theme picked in the editor.
	#isDark(): boolean {
		return this.closest(".wa-dark, .wa-light")?.classList.contains("wa-dark") ?? this.#scheme.matches;
	}

	#clear(): void {
		this.#side?.unmount();
		this.#side = undefined;
		this.replaceChildren();
	}

	async #show(): Promise<void> {
		this.#asked += 1;

		const asked = this.#asked;
		const change = this.#change;

		if (!this.isConnected || change === undefined) {
			return;
		}

		const name = this.getAttribute("name") ?? "";

		try {
			const { sideBySide } = await import("./side-by-side");
			const side = this.#side ?? sideBySide(this, (leftOut) => {
				this.dispatchEvent(new CustomEvent("pick", { "detail": leftOut }));
			}, (rows) => {
				this.dispatchEvent(new CustomEvent("discard", { "detail": rows }));
			});
			const draw = await side.show(name, languageOf(name), change, this.#dark
				? "dark"
				: "light");

			if (asked === this.#asked && this.isConnected) {
				if (this.#side === undefined) {
					this.replaceChildren();
					this.#side = side;
				}

				draw();
			}
		} catch {
			if (asked === this.#asked && this.isConnected) {
				this.#clear();
				this.append(plain(change));
			}
		}
	}
}

if (customElements.get("diff-view") === undefined) {
	customElements.define("diff-view", DiffView);
}

// `<diff-view>` from its options and handlers (theme/component).
export const diffView = component(definition);

declare global {
	// eslint-disable-next-line ts/naming-convention -- a custom element's tag is hyphenated by spec
	interface HTMLElementTagNameMap { "diff-view": DiffView }
}
