import type { Hub } from "@brianjenkins94/hub";
import type { Driver, Op } from "@brianjenkins94/playwright";
import { serve } from "@brianjenkins94/hub";
import { logger } from "@brianjenkins94/util/logger";

const log = logger({ "source": "shell" });

const PREVIEW_DRIVE = "preview.drive";
const LOADED_WITHIN_MS = 30_000;

export interface DrivenWindow {
	"page": HTMLIFrameElement;
	"load": (url: string) => void;
	"shownAt": () => string;
	// (where what's typed in its address bar goes)
	"reached": (typed: string) => Promise<string>;
}

export interface PreviewDrive {
	"call": "run" | "goto" | "at" | "picture";
	"port"?: number;
	"op"?: Op;
	"address"?: string;
}

export interface PreviewPicture { "data": string; "width": number; "height": number }

// (another site's page can't be read, only shown)
function readable({ page }: DrivenWindow): Window {
	if (page.contentDocument === null) {
		throw new Error("The window shows another site's page, which can't be read or used from here: send it to one of a run's own.");
	}

	return page.contentWindow;
}

async function loaded({ page }: DrivenWindow): Promise<void> {
	const until = Date.now() + LOADED_WITHIN_MS;

	while (page.contentDocument !== null && (page.contentDocument.URL === "about:blank" || page.contentDocument.readyState !== "complete")) {
		if (Date.now() > until) {
			throw new Error(`The window's page hadn't loaded after ${String(LOADED_WITHIN_MS / 1000)} seconds.`);
		}

		await new Promise((resolve) => {
			setTimeout(resolve, 50);
		});
	}
}

// The page in `window`, driven as Playwright drives one: what drives it is loaded by the first to ask.
export async function driverOf(window: Window | (() => Window)): Promise<Driver> {
	const [{ windowDriver }, { "default": script }] = await Promise.all([import("@brianjenkins94/playwright"), import("editor:playwright-page-script")]);

	return windowDriver(window, script);
}

async function goto({ page, load, reached }: DrivenWindow, address: string): Promise<void> {
	const to = await reached(address);

	if (page.contentDocument !== null && new URL(to).origin === location.origin) {
		await (await driverOf(() => page.contentWindow)).goto(to);

		return;
	}

	await new Promise((resolve) => {
		page.addEventListener("load", resolve, { "once": true });
		load(to);
	});
}

// What a page that sets no background has behind it: the browser's own, light or dark as its color-scheme goes.
function behind(page: Window): string {
	const schemes = page.getComputedStyle(page.document.documentElement).colorScheme.split(" ");
	const dark = schemes.includes("dark") && (!schemes.includes("light") || page.matchMedia("(prefers-color-scheme: dark)").matches);

	return dark
		? "#121212"
		: "#ffffff";
}

// What the window shows of its page. (drawn again from its document, as no page may photograph a tab: a frame of another
// site's inside it is left blank)
async function pictureOf(page: Window): Promise<PreviewPicture> {
	const { snapdom } = await import("@zumer/snapdom");
	const root = page.document.documentElement;
	const { "innerWidth": width, "innerHeight": height } = page;

	const canvas = await snapdom.toCanvas(root, {
		"clip": { "x": page.scrollX, "y": page.scrollY, "width": width, "height": height },
		"scale": 1,
		"dpr": 1,
		"backgroundColor": behind(page),
		// (what a script changed since the last one is read again)
		"invalidate": true
	});

	return {
		"data": canvas.toDataURL("image/png").split(",")[1],
		"width": canvas.width,
		"height": canvas.height
	};
}

// A window's page used as a person uses it there, for an agent (F-97): sent to an address as its address bar is, acted on
// as a spec's page is (F-22), and seen.
export function installPreviewDrive(hub: Hub, windowOf: (port: number | undefined) => DrivenWindow | undefined): void {
	serve(hub, PREVIEW_DRIVE, async (args) => {
		const { call, port, op, address } = args as PreviewDrive;
		using _ = log.span("editor.shell.preview-drive.answer", { "call": call, "port": port, "action": op?.action });
		const found = windowOf(port);

		if (found === undefined) {
			throw new Error(port === undefined
				? "No preview window is open."
				: `No preview window is open onto :${String(port)}.`);
		}

		if (call === "run") {
			return (await driverOf(readable(found))).run(op);
		}

		if (call === "goto") {
			await goto(found, address);
		}

		await loaded(found);

		return call === "picture"
			? pictureOf(readable(found))
			: {
					"address": found.shownAt(),
					"title": found.page.contentDocument?.title
				};
	});
}
