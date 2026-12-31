// What a preview's page says to the shell (shell/preview-reports.ts), posted to the window that holds its frame, or that
// opened it, each naming the preview window it's in. The page stays off the editor's hub: this is all the editor hears of it (D-56).
export type FromPage = { "window": string } & ({ "said": Said } | { "joined": true } | { "gone": true });

// A console call, a request its server refused, or an error nothing handled: where it was thrown, in the page's own
// addresses, and its stack.
export interface Said { "level": "debug" | "info" | "warn" | "error"; "message": string; "frame"?: string; "refused"?: true; "uncaught"?: { "url"?: string; "line"?: number; "column"?: number; "stack"?: string } }

// What a preview window's page said, from the shell to the workbench, which shows it. None said: its page is gone.
export const PREVIEW_SAID = "preview.said";

export interface PreviewSaid { "window": string; "said"?: Said }

// A page that failed, from the workbench to the shell, which shows it on its window and answers with what's chosen.
export const PREVIEW_FAILED = "preview.failed";

export interface PreviewFailed { "window": string; "label": string; "place"?: string }

export type FailedChoice = "open" | "console" | "dismiss";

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

	// (as its server has it: without the tab's own address in front)
	const pathOf = (url: string): string => {
		const { href, origin, pathname, search } = new URL(url, location.href);

		try {
			return origin === location.origin
				? decodeURIComponent(pathname.replace(/^.*\/__virtual__\/[^/]+\/\d+(?=\/)/u, "")) + search
				: href;
		} catch {
			return href;
		}
	};

	// What a module threw, where the browser says only "Script error.", as Chrome does of what it made itself (a refused
	// request read as JSON) while the module was still loading. One that failed fails the same way asked for again, and
	// isn't run again.
	const thrownLoading = async (): Promise<Error | undefined> => {
		// (import as the browser has it: a bundler makes one of its own of it. An app may not allow this)
		// eslint-disable-next-line no-new-func, ts/no-implied-eval -- it's this file's own text
		const imported = new Function("url", "return import(url)") as (url: string) => Promise<unknown>;

		for (const { src } of document.querySelectorAll<HTMLScriptElement>("script[type=module][src]")) {
			try {
				await imported(src);
			} catch (error) {
				return error as Error;
			}
		}

		return undefined;
	};

	addEventListener("error", (event) => {
		// (a resource that didn't load is an error event too, at its element, and isn't thrown: without a script, its page may be nothing)
		if (event.target instanceof HTMLScriptElement) {
			say({ "level": "error", "message": `Unable to load ${pathOf(event.target.src)}`, "uncaught": {} });
		} else if (event instanceof ErrorEvent && event.message === "Script error.") {
			void thrownLoading().catch(() => undefined).then((error: Error | undefined) => {
				say({
					"level": "error",
					"message": error === undefined
						? event.message
						: `Uncaught ${String(error)}`,
					"uncaught": { "stack": error?.stack }
				});
			});
		} else if (event instanceof ErrorEvent) {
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
	}, true);

	// A worker that fails tells only the page's own object for it, and one that couldn't load says nothing of why.
	globalThis.Worker = new Proxy(Worker, {
		"construct": (target, args: [string | URL, WorkerOptions?], newTarget) => {
			const worker = Reflect.construct(target, args, newTarget) as Worker;

			worker.addEventListener("error", (event) => {
				const thrown = event instanceof ErrorEvent;

				// (once the page's own listeners have had it)
				setTimeout(() => {
					if (!event.defaultPrevented) {
						say({
							"level": "error",
							"message": thrown
								? event.message
								: `Unable to load a worker, ${pathOf(String(args[0]))}, or something it imports`,
							"uncaught": thrown
								? { "url": event.filename, "line": event.lineno, "column": event.colno }
								: {}
						});
					}
				});
			});

			return worker;
		}
	});

	// (each thing the page asked for, once it's answered: the browser's own console names one refused, and nothing it throws does)
	new PerformanceObserver((list) => {
		for (const { name, responseStatus } of list.getEntries() as PerformanceResourceTiming[]) {
			if (responseStatus >= 400) {
				say({ "level": "warn", "message": `${String(responseStatus)} ${pathOf(name)}`, "refused": true });
			}
		}
	}).observe({ "type": "resource", "buffered": true });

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
