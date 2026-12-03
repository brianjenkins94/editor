/** @jsxImportSource preact */
import type { Hub } from "@brianjenkins94/hub";
import type { ShellFeature } from "./feature";
import { appWindow } from "@brianjenkins94/app-window";
import { serve } from "@brianjenkins94/hub";
import { AppWindow } from "lucide";
import { render } from "preact";
import { previewBody, previewFrame } from "theme/styles/shell";
import { site } from "./address";
import { Icon } from "./icon";
import { installPreviewRoutes } from "./preview-routes";
import "theme/components/button";

export interface PlaywrightCall {
	"call": "run" | "goto" | "url" | "title" | "release" | "fetch" | "evaluate" | "errors" | "emulate" | "routes" | "routed" | "answer";
	"args"?: unknown[];
	"page"?: string;
}

const CASCADE = 32;
const FIRST_AT = 96;
const WIDTH = 720;
const HEIGHT = 480;
const FEWEST_PLACES = 4;

function cascadeAt(opened: number): number {
	const room = Math.min(window.innerWidth - WIDTH, window.innerHeight - HEIGHT - CASCADE) - FIRST_AT;

	return FIRST_AT + (opened % Math.max(FEWEST_PLACES, Math.floor(room / CASCADE) + 1)) * CASCADE;
}

interface Server { "url": string; "windows": Set<HTMLElement>; "opened": number; "offUpdates": () => void }

const NO_SERVER = 0;

function WindowActions({ another }: { "another": () => void }) {
	return (
		<wa-button appearance="plain" size="small" title="Another window onto this server" aria-label="Another window onto this server" onClick={another}><Icon node={AppWindow} /></wa-button>
	);
}

function framesUnder(root: Window): Window[] {
	return [root, ...Array.from({ "length": root.frames.length }, (_, index) => framesUnder(root.frames[index]!)).flat()];
}

function install(hub: Hub): void {
	const servers = new Map<number, Server>();
	const used: HTMLElement[] = [];

	const useWindow = (element: HTMLElement): void => {
		used.splice(used.indexOf(element) >>> 0, 1);
		used.push(element);
	};

	const open = (port: number): HTMLElement | undefined => {
		const server = servers.get(port);

		if (server === undefined) {
			return undefined;
		}

		const frame = document.createElement("iframe");
		const body = document.createElement("div");
		const actions = document.createElement("div");
		const at = cascadeAt(server.opened);

		frame.className = previewFrame();
		frame.title = port === NO_SERVER ? "Preview" : `Preview :${String(port)}`;
		frame.allow = "cross-origin-isolated";
		frame.src = server.url;
		body.className = `wa-stack wa-gap-0 ${previewBody()}`;
		body.append(frame);

		const element = appWindow({
			"label": port === NO_SERVER ? "Preview" : `Preview :${String(port)}`,
			"closable": true,
			"width": WIDTH,
			"bodyHeight": HEIGHT,
			"headerActions": [actions],
			"children": [body],
			"onClose": () => {
				element.remove();
				used.splice(used.indexOf(element) >>> 0, 1);
				server.windows.delete(element);

				if (server.windows.size === 0 && port !== NO_SERVER) {
					hub.publish("preview.close", { "port": port });
				}
			}
		});

		element.dataset["previewPort"] = String(port);
		element.dataset["previewWindow"] = `${String(port)}~${String(server.opened + 1)}`;
		render(<WindowActions another={() => { open(port); }} />, actions);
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

	hub.subscribe("preview.close", (data) => {
		const { port } = data as { "port": number };
		const server = servers.get(port);

		if (server !== undefined) {
			server.offUpdates();

			for (const element of server.windows) {
				element.remove();
				used.splice(used.indexOf(element) >>> 0, 1);
			}

			servers.delete(port);
		}
	});

	const claimed = new Map<string, HTMLElement>();
	const openedForPage = new Set<HTMLElement>();

	const windowOf = (page: string, opening: boolean): HTMLElement | undefined => {
		const known = claimed.get(page);

		if (known?.isConnected === true) {
			return known;
		}

		const others = new Set(claimed.values());
		let found: HTMLElement | undefined;

		if (opening) {
			servers.set(NO_SERVER, servers.get(NO_SERVER) ?? { "url": "about:blank", "windows": new Set(), "opened": 0, "offUpdates": () => undefined });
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

			if (element !== undefined && openedForPage.delete(element) && given[0] !== true) {
				element.remove();
				used.splice(used.indexOf(element) >>> 0, 1);
				servers.get(NO_SERVER)?.windows.delete(element);
			}

			return undefined;
		}

		if (call === "fetch") {
			const { fetched, requestInit } = await import("@brianjenkins94/playwright");
			const [url, init] = given as [string, Parameters<typeof requestInit>[0]];

			return fetched(await fetch(url, requestInit(init)));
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

		// (a relative address is from the editor's site, as from Playwright's baseURL: not from where the page or the shell is)
		const sent = call === "goto" ? [new URL(String(given[0]), site()).href] : given;

		return (windowDriver(page)[call] as (...rest: unknown[]) => Promise<unknown>)(...sent);
	});
}

export const previewWindows: ShellFeature = {
	"start": ({ hub }) => {
		install(hub);
	}
};
