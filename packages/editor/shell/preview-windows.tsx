/** @jsxImportSource preact */
import type { AppWindow } from "@brianjenkins94/app-window";
import type { BrowserFrame } from "@brianjenkins94/browser-frame";
import type { Hub } from "@brianjenkins94/hub";
import type { Size } from "@brianjenkins94/playwright";
import type { ShellFeature } from "./feature";
import type { PreviewAsk } from "./preview-ask";
import type { DevtoolsPanel } from "./preview-devtools";
import { browserFrame } from "@brianjenkins94/browser-frame";
import { requestOnce, serve, serving } from "@brianjenkins94/hub";
import { render } from "preact";
import { useState } from "preact/hooks";
import { previewBody } from "theme/styles/shell";
import { PREVIEW_WINDOW } from "../shared/page-tap";
import { site } from "../shared/site";
import { parseVirtual, virtualUrl } from "../shared/virtual-path";
import { askInWindow } from "./preview-ask";
import { installPreviewCdp, openDevtoolsPanel } from "./preview-devtools";
import { driverOf, installPreviewDrive } from "./preview-drive";
import { CAN_PROFILE, createPreviewProfiler, installPreviewProfiler, PROFILE_MS } from "./preview-profile";
import { installPreviewReports } from "./preview-reports";
import { installPreviewRoutes } from "./preview-routes";
import { installPreviewStyles } from "./preview-styles";
import { installPreviewTop } from "./preview-top";
import "theme/components/button";
import "theme/components/input";

export interface PlaywrightCall {
	"call": "run" | "goto" | "reload" | "title" | "release" | "fetch" | "evaluate" | "errors" | "emulate" | "routes" | "routed" | "answer";
	"args"?: unknown[];
	"page"?: string;
}

const CASCADE = 32;
const FIRST_AT = 96;
const WIDTH = 720;
const HEIGHT = 480;
const DEVTOOLS_HEIGHT = 340;
const FEWEST_PLACES = 4;

function cascadeAt(opened: number): number {
	const room = Math.min(window.innerWidth - WIDTH, window.innerHeight - HEIGHT - CASCADE) - FIRST_AT;

	return FIRST_AT + (opened % Math.max(FEWEST_PLACES, Math.floor(room / CASCADE) + 1)) * CASCADE;
}

interface Server { "url": string; "windows": Set<AppWindow>; "away": Set<Window>; "opened": number; "offUpdates": () => void }

const NO_SERVER = 0;

// (this machine, as a program names it)
const LOCALHOST = /^(?:localhost|127\.0\.0\.1|\[::1\])$/u;

function WindowActions({ restart, another, away, profile, devtools }: { "restart"?: () => void; "another": () => void; "away"?: () => void; "profile": () => Promise<unknown>; "devtools": () => boolean }) {
	const [docked, setDocked] = useState(false);
	const [profiling, setProfiling] = useState(false);
	const title = CAN_PROFILE
		? `Profile its page for ${String(PROFILE_MS / 1000)} seconds`
		: "This browser can't profile a page: it has no JS Self-Profiling (Chrome and Edge do, Brave doesn't)";

	return (
		<>
			{restart !== undefined && <icon-button icon="rotate-ccw" label="Restart this server" onClick={restart} />}

			<icon-button icon="app-window" label="Another window onto this server" onClick={another} />

			{away !== undefined && <icon-button icon="external-link" label="Another, in a window of the browser's" onClick={away} />}

			<icon-button
				icon="gauge"
				label={profiling ? "Profiling its page…" : title}
				loading={profiling}
				disabled={!CAN_PROFILE}
				onClick={() => {
					setProfiling(true);
					void profile().catch(() => undefined).finally(() => {
						setProfiling(false);
					});
				}}
			/>

			<icon-button icon="bug" label={docked ? "Close DevTools" : "DevTools"} pressed={docked} onClick={() => { setDocked(devtools()); }} />
		</>
	);
}

// Where a window's page is, as localhost has it. (one of another site's can't be read)
function shownAt({ page }: BrowserFrame): string | undefined {
	const at = page.contentDocument?.location;
	const virtual = at === undefined
		? undefined
		: parseVirtual(at.pathname);

	if (virtual === undefined) {
		return undefined;
	}

	const path = virtual.rest === ""
		? "/"
		: virtual.rest;

	return `localhost:${String(virtual.port)}${path}${at.search}${at.hash}`;
}

// Where a test's page is, as the test has it: at localhost, for one a run serves. (its history can have moved it out of
// where its server's pages are, though it's still one of them)
function addressIn(page: Window): string {
	const { href, pathname, search, hash } = page.location;
	const virtual = parseVirtual(pathname);
	const loaded = page.performance.getEntriesByType("navigation")[0]?.name ?? "";
	const port = virtual?.port ?? (URL.canParse(loaded) ? parseVirtual(new URL(loaded).pathname)?.port : undefined);
	const path = virtual === undefined
		? pathname
		: virtual.rest;

	return port === undefined
		? href
		: new URL(path + search + hash, `http://localhost:${String(port)}`).href;
}

// A test's page as it asked to be: light or dark, and laid out at a size of its own, made smaller to fit its window.
function emulate(frame: HTMLIFrameElement, scheme: string, size: Size | null): void {
	const { style, "parentElement": within } = frame;
	const beside = [...within.children].filter((each) => each !== frame).reduce((sum, each) => sum + (each as HTMLElement).offsetHeight, 0);
	const scale = size === null
		? 1
		: Math.min(1, within.clientWidth / size.width, (within.clientHeight - beside) / size.height);
	const px = (length: number): string => (size === null
		? ""
		: `${String(length)}px`);

	/* eslint-disable webawesome/no-inline-styles -- what a Playwright page is given, not themeable chrome: the frame's color-scheme is what its prefers-color-scheme follows, and its size is its viewport's */
	style.colorScheme = scheme;
	style.flex = size === null
		? ""
		: "none";
	style.width = px(size?.width);
	style.height = px(size?.height);
	style.transformOrigin = "0 0";
	style.transform = scale === 1
		? ""
		: `scale(${String(scale)})`;
	// (what it takes up is what's seen of it)
	style.marginInlineEnd = px(size?.width * (scale - 1));
	style.marginBlockEnd = px(size?.height * (scale - 1));
	/* eslint-enable webawesome/no-inline-styles */
}

function framesUnder(root: Window): Window[] {
	return [
		root,
		...Array.from({ "length": root.frames.length }, (_, index) => framesUnder(root.frames[index])).flat()
	];
}

function install(hub: Hub, editor: HTMLIFrameElement): void {
	const servers = new Map<number, Server>();
	let windows: Promise<typeof import("@brianjenkins94/app-window")> | undefined;
	// What makes a window, loaded with the first one: dockview is a fifth of the script the page would start with, and
	// nothing else here needs it (D-79). One promise, so what's asked while it loads is answered in the order it was asked.
	const windowsLoaded = async () => {
		windows ??= import("@brianjenkins94/app-window");

		return windows;
	};
	const used: AppWindow[] = [];
	const undock = new WeakMap<HTMLElement, () => void>();
	const profile = createPreviewProfiler(hub);

	const profiled = (element: HTMLElement): { "key": string; "port": number; "page": Window } | undefined => {
		const page = element.querySelector("iframe")?.contentWindow;

		return page === null || page === undefined
			? undefined
			: {
					"key": element.dataset["previewWindow"],
					"port": Number(element.dataset["previewPort"]),
					"page": page
				};
	};

	const windowAt = ({ key, port }: { "key"?: string; "port"?: number }): AppWindow | undefined => (key === undefined
		? used.findLast((each) => port === undefined || servers.get(port)?.windows.has(each) === true)
		: used.find((each) => each.dataset["previewWindow"] === key));

	const useWindow = (element: AppWindow): void => {
		used.splice(used.indexOf(element) >>> 0, 1);
		used.push(element);
	};

	// Where a page goes or fetches: a relative address from the editor's site, as from Playwright's baseURL, and one at
	// localhost whose port a run's own server answers, that port's address in this tab (D-29). The editor's site can be at
	// localhost, on a port a run's server has in this tab too: its own addresses, a relative one and a port's, stay. (the tab is
	// asked for each time: an editor that reloads in its frame is another)
	const reached = async (given: string, withinMs = 0): Promise<string> => {
		const url = new URL(given, site());

		if (!LOCALHOST.test(url.hostname) || !URL.canParse(given) || parseVirtual(url.pathname) !== undefined) {
			return url.href;
		}

		const tab = await requestOnce(hub, "virtual.tab", undefined, { "timeoutMs": 10_000 }) as string;

		const port = Number(url.port === ""
			? "80"
			: url.port);

		const route = `virtual.request.${tab}.${String(port)}`;

		for (const until = Date.now() + withinMs; !serving(hub, route) && Date.now() < until;) {
			await new Promise((resolve) => {
				setTimeout(resolve, 100);
			});
		}

		// (one waited for is a run's, slow to answer: what's at that port outside the editor is another program's)
		return withinMs > 0 || serving(hub, route)
			? new URL(virtualUrl(new URL(site()).pathname, tab, port) + url.pathname.slice(1) + url.search + url.hash, site()).href
			: url.href;
	};

	// (what's typed in a window's address bar: a path of its server's, or an address, localhost's or another site's)
	const addressOf = (typed: string, port: number): string => {
		const trimmed = typed.trim();

		if (/^[a-z][\w+.-]*:\/\//iu.test(trimmed)) {
			return trimmed;
		}

		return /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/u.test(trimmed)
			? `http://${trimmed}`
			: `http://localhost:${String(port)}/${trimmed.replace(/^\//u, "")}`;
	};

	// (its page joins the editor as a preview's does, through the shell that opened it: shared/page-tap.ts)
	const openAway = (port: number): void => {
		const server = servers.get(port);
		const page = server === undefined
			? null
			: window.open(server.url, `${PREVIEW_WINDOW}${String(port)}~${String(server.opened + 1)}`, `popup,width=${String(WIDTH)},height=${String(HEIGHT)}`);

		if (page !== null) {
			server.opened += 1;
			server.away.add(page);
		}
	};

	const open = (made: Awaited<typeof windows>, port: number): AppWindow | undefined => {
		const server = servers.get(port);

		if (server === undefined) {
			return undefined;
		}

		const key = `${String(port)}~${String(server.opened + 1)}`;
		const actions = document.createElement("div");

		actions.className = "wa-cluster wa-flex-nowrap wa-gap-3xs";

		const at = cascadeAt(server.opened);
		let devtools: DevtoolsPanel | undefined;
		let height = HEIGHT;

		const body = browserFrame({
			"label": port === NO_SERVER
				? "Preview"
				: `Preview :${String(port)}`,
			// (what its page's tap knows its window by, and page_eval's `window`)
			"name": PREVIEW_WINDOW + key,
			"allow": "cross-origin-isolated",
			"src": server.url
		});

		body.classList.add(previewBody().className);

		if (port !== NO_SERVER) {
			body.setAttribute("address", `localhost:${String(port)}/`);
			body.addEventListener("arrive", () => {
				const address = shownAt(body);

				if (address !== undefined) {
					body.setAttribute("address", address);
				}
			});
			// (a path of its server's or another port's address, as a browser's address bar takes one)
			body.addEventListener("go", (event) => {
				void reached(addressOf((event as CustomEvent<string>).detail, port)).then((url) => {
					body.setAttribute("src", url);
				});
			});
		}

		const element = made.appWindow({
			"label": port === NO_SERVER
				? "Preview"
				: `Preview :${String(port)}`,
			"closable": true,
			"width": WIDTH,
			"bodyHeight": HEIGHT,
			"headerActions": [actions],
			"children": [body],
			"onClose": () => {
				undock.get(element)?.();
				element.remove();
				used.splice(used.indexOf(element) >>> 0, 1);
				server.windows.delete(element);

				if (server.windows.size === 0 && [...server.away].every(({ closed }) => closed) && port !== NO_SERVER) {
					hub.publish("preview.close", { "port": port });
				}
			}
		});

		element.dataset["previewPort"] = String(port);
		element.dataset["previewWindow"] = key;
		render(
			<WindowActions
				restart={port === NO_SERVER
					? undefined
					: () => { hub.publish("preview.restart", { "port": port }); }}
				another={() => { open(made, port); }}
				away={port === NO_SERVER
					? undefined
					: () => { openAway(port); }}
				profile={async () => {
					const found = profiled(element);

					return found === undefined
						? undefined
						: profile(found);
				}}
				devtools={() => {
					if (devtools === undefined) {
						devtools = openDevtoolsPanel(hub, element.dataset["previewWindow"], body.page);
						undock.set(element, devtools.dispose);
						body.append(devtools.element);
						height = element.offsetHeight;
						element.setAttribute("body-height", String(Math.max(height, Math.min(height + DEVTOOLS_HEIGHT, window.innerHeight - element.getBoundingClientRect().top - FIRST_AT))));
					} else {
						devtools.dispose();
						undock.delete(element);
						devtools = undefined;
						element.setAttribute("body-height", String(height));
					}

					return devtools !== undefined;
				}}
			/>,
			actions
		);
		element.initialLeft = at;
		element.initialTop = at;
		server.opened += 1;
		server.windows.add(element);
		element.addEventListener("app-front", () => {
			useWindow(element);
		});
		document.body.append(element);

		return element;
	};

	hub.subscribe("preview.ready", (data) => {
		const { port, url } = data as { "port": number; "url": string };

		const server: Server = {
			"url": url,
			"windows": new Set(),
			"away": new Set(),
			"opened": 0,
			"offUpdates": hub.subscribe(`preview.hmr.${String(port)}`, (message) => {
				const { windows, away } = servers.get(port) ?? { "windows": [], "away": [] };

				for (const page of [
					...[...windows].map((element) => element.querySelector("iframe")?.contentWindow),
					...away
				]) {
					if (page?.closed === false) {
						for (const target of framesUnder(page)) {
							target.postMessage(message, "*");
						}
					}
				}
			})
		};

		servers.set(port, server);
		void windowsLoaded().then((made) => {
			// (it may have stopped as they loaded)
			if (servers.get(port) === server) {
				open(made, port);
			}
		});
	});

	// A window onto any port a run serves, as a browser opens one on localhost: another, where it has one already. (its
	// windows closing don't stop the server, as a browser's tab closing doesn't; a run says it's listening a moment before its
	// server answers here)
	serve(hub, "preview.open", async (args) => {
		const { path = "/", port, run = false } = args as { "path"?: string; "port": number; "run"?: boolean };

		const made = await windowsLoaded();
		const url = servers.get(port)?.url ?? await reached(`http://localhost:${String(port)}${path}`, run
			? 10_000
			: 0);

		if (!servers.has(port)) {
			servers.set(port, {
				"url": url,
				"windows": new Set(),
				"away": new Set(),
				"opened": 0,
				"offUpdates": () => undefined
			});
		}

		open(made, port);
	});

	hub.subscribe("preview.show", (data) => {
		const { port } = data as { "port": number };

		void windowsLoaded().then((made) => {
			const shown = used.findLast((element) => servers.get(port)?.windows.has(element) === true) ?? open(made, port);

			shown?.toFront();
		});
	});

	// (a preview's call outside its server, asked in its window, the one in front: none shown, each collapsed or behind another's tab, or the
	// browser's tab hidden, is nobody watching, F-65)
	serve(hub, "preview.ask", async (args) => {
		const ask = args as PreviewAsk;
		const windows = servers.get(ask.port)?.windows;
		const shown = used.findLast((element) => windows?.has(element) === true && element.bodyShown);

		if (shown === undefined || document.visibilityState !== "visible") {
			return "unwatched";
		}

		// (a test's page opens over its server's window)
		shown.toFront();

		return askInWindow(shown, ask);
	});

	const closeServer = (port: number): void => {
		const server = servers.get(port);

		if (server !== undefined) {
			server.offUpdates();

			for (const page of server.away) {
				page.close();
			}

			for (const element of server.windows) {
				undock.get(element)?.();
				element.remove();
				used.splice(used.indexOf(element) >>> 0, 1);
			}

			servers.delete(port);
		}
	};

	hub.subscribe("preview.close", (data) => {
		closeServer((data as { "port": number }).port);
	});

	// (the editor's runs, and their servers, go as it reloads, with nobody left to say so)
	editor.addEventListener("load", function() {
		for (const port of servers.keys()) {
			if (port !== NO_SERVER) {
				closeServer(port);
			}
		}
	});

	installPreviewTop();
	installPreviewReports(hub, (window) => windowAt({ "key": window.slice(PREVIEW_WINDOW.length) })?.querySelector<BrowserFrame>("browser-frame") ?? undefined);
	installPreviewCdp(hub, (asked) => {
		const element = windowAt(asked);
		const frame = element?.querySelector("iframe");

		return element === undefined || frame === null || frame === undefined
			? undefined
			: { "key": element.dataset["previewWindow"], "frame": frame };
	});

	installPreviewDrive(hub, (port) => {
		const element = windowAt({ "port": port });
		const body = element?.querySelector<BrowserFrame>("browser-frame");

		return element === undefined
			? undefined
			: {
					"page": body.page,
					"load": (url) => { body.setAttribute("src", url); },
					"shownAt": () => shownAt(body) ?? body.getAttribute("src"),
					"reached": async (typed) => reached(addressOf(typed, Number(element.dataset["previewPort"])))
				};
	});

	installPreviewStyles(hub, () => windowAt({})?.querySelector<BrowserFrame>("browser-frame")?.page);

	installPreviewProfiler(hub, profile, (asked) => {
		const element = windowAt(asked);

		return element === undefined
			? undefined
			: profiled(element);
	});

	const claimed = new Map<string, AppWindow>();
	const openedForPage = new Set<AppWindow>();
	// (the last failed test's window, left open to look at: each holds a whole editor, so only one is, F-25)
	let leftOpen: AppWindow | undefined;
	const closeOpened = (element: AppWindow) => {
		undock.get(element)?.();
		element.remove();
		used.splice(used.indexOf(element) >>> 0, 1);
		servers.get(NO_SERVER)?.windows.delete(element);
	};

	const windowOf = (page: string, opening?: Awaited<typeof windows>): AppWindow | undefined => {
		const known = claimed.get(page);

		if (known?.isConnected === true) {
			return known;
		}

		const others = new Set(claimed.values());
		let found: AppWindow | undefined;

		if (opening !== undefined) {
			servers.set(NO_SERVER, servers.get(NO_SERVER) ?? {
				"url": "about:blank",
				"windows": new Set(),
				"away": new Set(),
				"opened": 0,
				"offUpdates": () => undefined
			});
			found = open(opening, NO_SERVER);

			if (found !== undefined) {
				openedForPage.add(found);
			}
		} else {
			found = used.filter((element) => !others.has(element)).at(-1);
		}

		if (found !== undefined) {
			claimed.set(page, found);
		}

		return found;
	};

	const schemes = new Map<string, string>();
	const sizes = new Map<string, Size | null>();
	const emulating = new Map<string, ResizeObserver>();
	const emulateIn = (page: string, frame: HTMLIFrameElement): void => {
		const apply = (): void => {
			emulate(frame, schemes.get(page) ?? "", sizes.get(page) ?? null);
		};

		apply();

		if (!emulating.has(page)) {
			const observer = new ResizeObserver(apply);

			observer.observe(frame.parentElement);
			emulating.set(page, observer);
		}
	};

	// A page's address, said to its run whenever it's another: as it's asked something, as a page loads, and as its history moves.
	const addresses = new Map<string, string>();
	const following = new Map<string, { "frame": HTMLIFrameElement; "stop": () => void }>();
	const sayAddress = (page: string, frame: HTMLIFrameElement): void => {
		// (one of another site's can't be read)
		const address = frame.contentDocument === null
			? frame.src
			: addressIn(frame.contentWindow);

		if (addresses.get(page) !== address) {
			addresses.set(page, address);
			hub.publish(`playwright.at.${page}`, address);
		}
	};
	const followAddress = (page: string, frame: HTMLIFrameElement): void => {
		if (following.get(page)?.frame === frame) {
			return;
		}

		const said = (): void => {
			sayAddress(page, frame);
		};
		const loaded = (): void => {
			said();
			(frame.contentWindow as Window & { "navigation"?: EventTarget }).navigation?.addEventListener("currententrychange", said);
		};

		// (another window than it had, if a person closed that)
		emulating.get(page)?.disconnect();
		emulating.delete(page);
		following.get(page)?.stop();
		following.set(page, {
			"frame": frame,
			"stop": () => {
				frame.removeEventListener("load", loaded);
			}
		});
		frame.addEventListener("load", loaded);

		if (frame.contentDocument !== null) {
			loaded();
		}
	};

	const routes = installPreviewRoutes(hub, (page) => claimed.get(page)?.querySelector("iframe")?.contentWindow);

	const release = (page: string, kept: boolean): void => {
		routes.release(page);

		const element = claimed.get(page);

		schemes.delete(page);
		claimed.delete(page);
		sizes.delete(page);
		emulating.get(page)?.disconnect();
		emulating.delete(page);
		addresses.delete(page);
		following.get(page)?.stop();
		following.delete(page);

		if (element === undefined || !openedForPage.delete(element)) {
			return;
		}

		if (!kept) {
			closeOpened(element);

			return;
		}

		if (leftOpen?.isConnected === true) {
			closeOpened(leftOpen);
		}

		leftOpen = element;
	};

	const followed = new Set<string>();

	serve(hub, "playwright.run", async (args) => {
		const { call, "args": given = [], "page": asking = "" } = args as PlaywrightCall;

		// (its run holds the page's lock: here once that's let go, released or its run stopped)
		if (!followed.has(asking)) {
			followed.add(asking);
			void navigator.locks.request(asking, () => {
				followed.delete(asking);
				release(asking, false);
			});
		}

		if (call === "routes") {
			routes.routes(asking, given[0] as Parameters<typeof routes.routes>[1]);

			return undefined;
		}

		if (call === "routed") {
			return routes.routed(asking);
		}

		if (call === "answer") {
			routes.answer(given[0] as string, given[1] as Parameters<typeof routes.answer>[1]);

			return undefined;
		}

		if (call === "release") {
			release(asking, given[0] === true);

			return undefined;
		}

		if (call === "fetch") {
			const { fetched, requestInit } = await import("@brianjenkins94/playwright");
			const [url, init] = given as [string, Parameters<typeof requestInit>[0]];

			return fetched(await fetch(await reached(url), requestInit(init)));
		}

		if (call === "emulate") {
			const [asked] = given as [{ "colorScheme"?: "light" | "dark" | null; "viewport"?: Size | null }];
			const frame = claimed.get(asking)?.querySelector("iframe");

			if (asked.colorScheme !== undefined) {
				schemes.set(asking, asked.colorScheme ?? "");
			}

			if (asked.viewport !== undefined) {
				sizes.set(asking, asked.viewport);
			}

			if (frame !== null && frame !== undefined) {
				emulateIn(asking, frame);
			}

			return undefined;
		}

		const opening = call === "goto"
			? await windowsLoaded()
			: undefined;

		// (its run may have stopped as they loaded, with nobody left to close a window)
		if (!followed.has(asking)) {
			throw new Error("The run this page belongs to has stopped.");
		}

		const element = windowOf(asking, opening);
		const frame = element?.querySelector("iframe");

		if (frame !== null && frame !== undefined) {
			followAddress(asking, frame);

			// (a window a person has open is as they have it)
			if (!emulating.has(asking) && openedForPage.has(element)) {
				emulateIn(asking, frame);
			}
		}

		const page = frame?.contentWindow;

		if (page === null || page === undefined) {
			if (call === "run") {
				return { "done": false, "why": "no preview window is open" };
			}

			throw new Error("no preview window is open");
		}

		const driver = await driverOf(page);
		const sent = call === "goto"
			? [await reached(String(given[0]))]
			: given;

		try {
			return await (driver[call] as (...rest: unknown[]) => Promise<unknown>)(...sent);
		} finally {
			// (before its answer, so a test asks its page where it is as soon as it's gone)
			if (claimed.has(asking) && frame.isConnected) {
				sayAddress(asking, frame);
			}
		}
	});
}

export const previewWindows: ShellFeature = {
	"start": ({ hub, editor }) => {
		install(hub, editor);
	}
};
