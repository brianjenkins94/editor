// What a preview's page says to the shell (shell/preview-reports.ts), posted to the window that holds its frame, or that
// opened it, each naming the preview window it's in. The page stays off the editor's hub: this is all the editor hears of it (D-56).
export type FromPage = { "window": string } & ({ "said": Said } | { "joined": true } | { "gone": true });

// A console call, or an error nothing handled: where it was thrown, in the page's own addresses, and its stack.
export interface Said { "level": "debug" | "info" | "warn" | "error"; "message": string; "frame"?: string; "uncaught"?: { "url"?: string; "line"?: number; "column"?: number; "stack"?: string } }

// What a preview window's page said, from the shell to the workbench, which shows it. None said: its page is gone.
export const PREVIEW_SAID = "preview.said";

export interface PreviewSaid { "window": string; "said"?: Said }

export const PAGE_TAP = "editor.page-tap";

// What names a preview window's frame: its page's window.name, and the scope its records are filed under.
export const PREVIEW_WINDOW = "preview:";

// (its source goes in a preview's page, so it holds all it uses)
export function installPageTap(channel: string, named: string): void {
	const LONGEST = 10_000;
	let top: Window = window;

	// (a frame the app has in its page is in the same preview window)
	try {
		while (!top.name.startsWith(named) && top.parent !== top) {
			top = top.parent;
		}
	} catch { /* a window of another site's: not a preview's */ }

	let known = "";

	try {
		known = top.name;
	} catch { /* (as above) */ }

	// (a preview's page in a window of its own was opened by the shell)
	const shell = (top.parent === top
		? top.opener
		: top.parent) as Window | null;

	if (!known.startsWith(named) || shell === null) {
		return;
	}

	const tell = (message: Record<string, unknown>, port?: MessagePort): void => {
		shell.postMessage({
			[channel]: { "window": known, ...message }
		}, location.origin, port === undefined
			? []
			: [port]);
	};

	const shown = (value: unknown): string => {
		if (typeof value === "string") {
			return value;
		}

		if (value instanceof Error) {
			return value.stack ?? String(value);
		}

		try {
			return JSON.stringify(value) ?? String(value);
		} catch {
			return String(value);
		}
	};

	const frame = top === window
		? undefined
		: location.pathname + location.search;

	const say = (said: Said): void => {
		// (a tap never breaks the page it's in)
		try {
			tell({
				"said": {
					...said,
					"message": said.message.slice(0, LONGEST),
					"frame": frame
				}
			});
		} catch { /* the window's going */ }
	};

	// What observability prints of a record its hub carries. An app that joins sends those itself, so they're held until
	// the page has loaded, and said only if it hasn't joined.
	const ECHO = Symbol.for("@brianjenkins94/observability.consoleEcho");
	// (the window's page joins, for its frames too)
	const joined = (): boolean => (top as unknown as { "__editorTap"?: { "joined": boolean } })["__editorTap"]?.joined === true;
	let held: Said[] | undefined = [];

	const heard = (said: Said): void => {
		if ((globalThis as unknown as Record<symbol, unknown>)[ECHO] !== true) {
			say(said);
		} else if (held !== undefined) {
			held.push(said);
		} else if (!joined()) {
			say(said);
		}
	};

	for (const [method, level] of [
		["log", "info"],
		["info", "info"],
		["warn", "warn"],
		["error", "error"],
		["debug", "debug"]
	] as const) {
		const original = console[method].bind(console) as (...args: unknown[]) => void;

		console[method] = (...args: unknown[]): void => {
			original(...args);
			heard({ "level": level, "message": args.map(shown).join(" ") });
		};
	}

	addEventListener("load", () => {
		const waiting = held ?? [];

		held = undefined;

		if (!joined()) {
			waiting.forEach(say);
		}
	}, { "once": true });

	addEventListener("error", (event) => {
		// (a resource that didn't load is an error event too, at its element, and isn't thrown)
		if (event instanceof ErrorEvent) {
			say({
				"level": "error",
				"message": event.message === ""
					? "Uncaught error"
					: event.message,
				"uncaught": {
					"url": event.filename,
					"line": event.lineno,
					"column": event.colno,
					"stack": (event.error as Error | undefined)?.stack
				}
			});
		}
	});
	addEventListener("unhandledrejection", (event) => {
		const reason = event.reason as unknown;

		say({
			"level": "error",
			"message": `Uncaught (in promise) ${reason instanceof Error
				? String(reason)
				: shown(reason)}`,
			"uncaught": {
				"stack": reason instanceof Error
					? reason.stack
					: undefined
			}
		});
	});

	if (top === window) {
		addEventListener("pagehide", () => {
			tell({ "gone": true });
		});

		// What an app that uses observability joins through (its linkPreviewHost).
		const tap = {
			"window": known,
			"joined": false,
			"connect": (): MessagePort => {
				const { port1, port2 } = new MessageChannel();

				tap.joined = true;
				tell({ "joined": true }, port2);

				return port1;
			}
		};

		(window as unknown as { "__editorTap": unknown })["__editorTap"] = tap;
	}
}
