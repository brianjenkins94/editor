/** @jsxImportSource preact */
import type { Hub } from "@brianjenkins94/hub";
import type { ShellFeature } from "./feature";
import type { PreviewAsk } from "./preview-ask";
import type { DevtoolsPanel } from "./preview-devtools";
import { appWindow } from "@brianjenkins94/app-window";
import { requestOnce, serve, serving } from "@brianjenkins94/hub";
import { AppWindow, Bug, Gauge, RotateCcw } from "lucide";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { previewBody, previewFrame } from "theme/styles/shell";
import { PREVIEW_WINDOW } from "../shared/page-tap";
import { site } from "../shared/site";
import { parseVirtual, virtualUrl } from "../shared/virtual-path";
import { Icon } from "./icon";
import { askInWindow } from "./preview-ask";
import { installPreviewCdp, openDevtoolsPanel } from "./preview-devtools";
import { CAN_PROFILE, createPreviewProfiler, installPreviewProfiler, PROFILE_MS } from "./preview-profile";
import { installPreviewReports } from "./preview-reports";
import { installPreviewRoutes } from "./preview-routes";
import "theme/components/button";
import "theme/components/input";

export interface PlaywrightCall {
	"call": "run" | "goto" | "url" | "title" | "release" | "fetch" | "evaluate" | "errors" | "emulate" | "routes" | "routed" | "answer";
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

interface Server { "url": string; "windows": Set<HTMLElement>; "opened": number; "offUpdates": () => void }

const NO_SERVER = 0;

// (this machine, as a program names it)
const LOCALHOST = /^(?:localhost|127\.0\.0\.1|\[::1\])$/u;

function WindowActions({ restart, another, profile, devtools }: { "restart"?: () => void; "another": () => void; "profile": () => Promise<unknown>; "devtools": () => boolean }) {
	const [docked, setDocked] = useState(false);
	const [profiling, setProfiling] = useState(false);
	const title = CAN_PROFILE
		? `Profile its page for ${String(PROFILE_MS / 1000)} seconds`
		: "This browser can't profile a page: it has no JS Self-Profiling (Chrome and Edge do, Brave doesn't)";

	return (
		<>
			{restart !== undefined && <wa-button appearance="plain" size="small" title="Restart this server" aria-label="Restart this server" onClick={restart}><Icon node={RotateCcw} /></wa-button>}

			<wa-button appearance="plain" size="small" title="Another window onto this server" aria-label="Another window onto this server" onClick={another}><Icon node={AppWindow} /></wa-button>

			{/* (the title is around the button: a disabled one's own never shows) */}
			<span title={profiling ? "Profiling its page…" : title}>
				<wa-button
					appearance="plain"
					size="small"
					aria-label={profiling ? "Profiling its page" : "Profile its page"}
					loading={profiling}
					disabled={!CAN_PROFILE}
					onClick={() => {
						setProfiling(true);
						void profile().catch(() => undefined).finally(() => { setProfiling(false); });
					}}
				>
					<Icon node={Gauge} />
				</wa-button>
			</span>

			<wa-button appearance={docked ? "filled" : "plain"} size="small" title={docked ? "Close DevTools" : "DevTools"} aria-label={docked ? "Close DevTools" : "DevTools"} onClick={() => { setDocked(devtools()); }}><Icon node={Bug} /></wa-button>
		</>
	);
}

// A window's address: where its page is, as localhost has it, and where to go, a path of its server's or another port's
// address, as a browser's address bar takes one.
function AddressBar({ frame, port, go }: { "frame": HTMLIFrameElement; "port": number; "go": (address: string) => void }) {
	const [address, setAddress] = useState(`localhost:${String(port)}/`);

	useEffect(function() {
		const shown = (): void => {
			const at = frame.contentWindow?.location;
			const virtual = at === undefined
				? undefined
				: parseVirtual(at.pathname);

			if (virtual !== undefined) {
				const path = virtual.rest === ""
					? "/"
					: virtual.rest;

				setAddress(`localhost:${String(virtual.port)}${path}${at.search}${at.hash}`);
			}
		};

		frame.addEventListener("load", shown);

		return () => {
			frame.removeEventListener("load", shown);
		};
	}, [frame]);

	return (
		<wa-input
			size="small"
			value={address}
			autocapitalize="off"
			autocorrect="off"
			spellcheck={false}
			aria-label="Address"
			onInput={(event: Event) => { setAddress((event.currentTarget as HTMLInputElement).value); }}
			onKeyDown={(event: KeyboardEvent) => {
				if (event.key === "Enter") {
					event.preventDefault();
					go(address);
				}
			}}
		/>
	);
}

function framesUnder(root: Window): Window[] {
	return [
		root,
		...Array.from({ "length": root.frames.length }, (_, index) => framesUnder(root.frames[index])).flat()
	];
}

function install(hub: Hub, editor: HTMLIFrameElement): void {
	const servers = new Map<number, Server>();
	const used: HTMLElement[] = [];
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

	const windowAt = ({ key, port }: { "key"?: string; "port"?: number }): HTMLElement | undefined => (key === undefined
		? used.findLast((each) => port === undefined || servers.get(port)?.windows.has(each) === true)
		: used.find((each) => each.dataset["previewWindow"] === key));

	const useWindow = (element: HTMLElement): void => {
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

		return serving(hub, route)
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

	const open = (port: number): HTMLElement | undefined => {
		const server = servers.get(port);

		if (server === undefined) {
			return undefined;
		}

		const frame = document.createElement("iframe");
		const key = `${String(port)}~${String(server.opened + 1)}`;
		const body = document.createElement("div");
		const actions = document.createElement("div");
		const at = cascadeAt(server.opened);
		let devtools: DevtoolsPanel | undefined;

		frame.className = previewFrame();
		frame.title = port === NO_SERVER
			? "Preview"
			: `Preview :${String(port)}`;
		// (what its page's tap knows its window by, and page_eval's `window`)
		frame.name = PREVIEW_WINDOW + key;
		frame.allow = "cross-origin-isolated";
		frame.src = server.url;
		body.className = `wa-stack wa-gap-0 ${previewBody()}`;

		if (port !== NO_SERVER) {
			const bar = document.createElement("div");
			const go = (typed: string): void => {
				void reached(addressOf(typed, port)).then((url) => {
					frame.src = url;
				});
			};

			render(<AddressBar frame={frame} port={port} go={go} />, bar);
			body.append(bar);
		}

		body.append(frame);

		const element = appWindow({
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

				if (server.windows.size === 0 && port !== NO_SERVER) {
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
				another={() => { open(port); }}
				profile={async () => {
					const found = profiled(element);

					return found === undefined
						? undefined
						: profile(found);
				}}
				devtools={() => {
					if (devtools === undefined) {
						devtools = openDevtoolsPanel(hub, element.dataset["previewWindow"], frame);
						undock.set(element, devtools.dispose);
						body.append(devtools.element);
						element.setAttribute("body-height", String(Math.max(HEIGHT, Math.min(HEIGHT + DEVTOOLS_HEIGHT, window.innerHeight - element.getBoundingClientRect().top - FIRST_AT))));
					} else {
						devtools.dispose();
						undock.delete(element);
						devtools = undefined;
						element.setAttribute("body-height", String(HEIGHT));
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
		document.body.append(element);
		useWindow(element);
		element.addEventListener("pointerdown", () => {
			useWindow(element);
		});

		return element;
	};

	hub.subscribe("preview.ready", (data) => {
		const { port, url } = data as { "port": number; "url": string };

		servers.set(port, {
			"url": url,
			"windows": new Set(),
			"opened": 0,
			"offUpdates": hub.subscribe(`preview.hmr.${String(port)}`, (message) => {
				for (const element of servers.get(port)?.windows ?? []) {
					const page = element.querySelector("iframe")?.contentWindow;

					if (page !== null && page !== undefined) {
						for (const target of framesUnder(page)) {
							target.postMessage(message, "*");
						}
					}
				}
			})
		});
		open(port);
	});

	// A window onto any port a run serves, as a browser opens one on localhost: another, where it has one already. (its
	// windows closing don't stop the server, as a browser's tab closing doesn't; a run says it's listening a moment before its
	// server answers here)
	hub.subscribe("preview.open", (data) => {
		const { port, run = false } = data as { "port": number; "run"?: boolean };

		if (servers.has(port)) {
			open(port);

			return;
		}

		void reached(`http://localhost:${String(port)}/`, run
			? 10_000
			: 0).then((url) => {
			servers.set(port, {
				"url": url,
				"windows": new Set(),
				"opened": 0,
				"offUpdates": () => undefined
			});
			open(port);
		});
	});

	hub.subscribe("preview.show", (data) => {
		const { port } = data as { "port": number };
		const windows = servers.get(port)?.windows ?? new Set<HTMLElement>();
		const shown = used.findLast((element) => windows.has(element)) ?? open(port);

		if (shown !== undefined) {
			const front = Math.max(...used.map((element) => Number(getComputedStyle(element).zIndex)));

			shown.removeAttribute("collapsed");
			shown.style.setProperty("--app-window-z", String(front + 1));
			useWindow(shown);
		}
	});

	// (a preview's call outside its server, asked in its window, the one in front: none shown, or the tab hidden, is
	// nobody watching, F-65)
	serve(hub, "preview.ask", async (args) => {
		const ask = args as PreviewAsk;
		const windows = servers.get(ask.port)?.windows;
		const shown = used.findLast((element) => windows?.has(element) === true && !element.hasAttribute("collapsed"));

		return shown === undefined || document.visibilityState !== "visible"
			? "unwatched"
			: askInWindow(shown, ask);
	});

	const closeServer = (port: number): void => {
		const server = servers.get(port);

		if (server !== undefined) {
			server.offUpdates();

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

	installPreviewReports(hub);
	installPreviewCdp(hub, (asked) => {
		const element = windowAt(asked);
		const frame = element?.querySelector("iframe");

		return element === undefined || frame === null || frame === undefined
			? undefined
			: { "key": element.dataset["previewWindow"], "frame": frame };
	});

	installPreviewProfiler(hub, profile, (asked) => {
		const element = windowAt(asked);

		return element === undefined
			? undefined
			: profiled(element);
	});

	const claimed = new Map<string, HTMLElement>();
	const openedForPage = new Set<HTMLElement>();
	// (the last failed test's window, left open to look at: each holds a whole editor, so only one is, F-25)
	let leftOpen: HTMLElement | undefined;
	const closeOpened = (element: HTMLElement) => {
		undock.get(element)?.();
		element.remove();
		used.splice(used.indexOf(element) >>> 0, 1);
		servers.get(NO_SERVER)?.windows.delete(element);
	};

	const windowOf = (page: string, opening: boolean): HTMLElement | undefined => {
		const known = claimed.get(page);

		if (known?.isConnected === true) {
			return known;
		}

		const others = new Set(claimed.values());
		let found: HTMLElement | undefined;

		if (opening) {
			servers.set(NO_SERVER, servers.get(NO_SERVER) ?? {
				"url": "about:blank",
				"windows": new Set(),
				"opened": 0,
				"offUpdates": () => undefined
			});
			found = open(NO_SERVER);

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
	const emulateScheme = (frame: HTMLIFrameElement, scheme: string): void => {
		// eslint-disable-next-line webawesome/no-inline-styles -- a Playwright page's colorScheme: the frame's color-scheme is what its prefers-color-scheme follows, not themeable chrome
		frame.style.colorScheme = scheme;
	};

	const routes = installPreviewRoutes(hub, (page) => claimed.get(page)?.querySelector("iframe")?.contentWindow);

	serve(hub, "playwright.run", async (args) => {
		const { call, "args": given = [], "page": asking = "" } = args as PlaywrightCall;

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
			routes.release(asking);

			const element = claimed.get(asking);

			schemes.delete(asking);
			claimed.delete(asking);

			if (element !== undefined && openedForPage.delete(element)) {
				if (given[0] !== true) {
					closeOpened(element);
				} else {
					if (leftOpen?.isConnected === true) {
						closeOpened(leftOpen);
					}

					leftOpen = element;
				}
			}

			return undefined;
		}

		if (call === "fetch") {
			const { fetched, requestInit } = await import("@brianjenkins94/playwright");
			const [url, init] = given as [string, Parameters<typeof requestInit>[0]];

			return fetched(await fetch(await reached(url), requestInit(init)));
		}

		if (call === "emulate") {
			const [{ colorScheme }] = given as [{ "colorScheme"?: "light" | "dark" | null }];

			schemes.set(asking, colorScheme ?? "");

			const frame = claimed.get(asking)?.querySelector("iframe");

			if (frame !== null && frame !== undefined) {
				emulateScheme(frame, colorScheme ?? "");
			}

			return undefined;
		}

		const frame = windowOf(asking, call === "goto")?.querySelector("iframe");

		if (frame !== null && frame !== undefined && schemes.has(asking)) {
			emulateScheme(frame, schemes.get(asking) ?? "");
		}

		const page = frame?.contentWindow;

		if (page === null || page === undefined) {
			if (call === "run") {
				return { "done": false, "why": "no preview window is open" };
			}

			throw new Error("no preview window is open");
		}

		const { windowDriver } = await import("@brianjenkins94/playwright");

		const sent = call === "goto"
			? [await reached(String(given[0]))]
			: given;

		return (windowDriver(page)[call] as (...rest: unknown[]) => Promise<unknown>)(...sent);
	});
}

export const previewWindows: ShellFeature = {
	"start": ({ hub, editor }) => {
		install(hub, editor);
	}
};
