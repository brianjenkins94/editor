import type { Hub } from "@brianjenkins94/hub";
import { serve } from "@brianjenkins94/hub";
import { logger } from "@brianjenkins94/util/logger";

const log = logger({ "source": "shell" });

const PREVIEW_STYLES = "preview.styles";

// (how long the tab may take to be seen as it is now, and how long the page is watched for moving by itself)
const SEEN_WITHIN_MS = 5000;
const STILL_MS = 300;

// (its side, in the page's pixels, in the corner its pictures leave out)
const MARK = 8;

// What a page shows of a stylesheet, tried a declaration at a time (F-231): `text` is the stylesheet with one more out. One
// that shows nothing stays out for the next.
export type PreviewStyles =
	| { "call": "start"; "path": string; "text": string }
	| { "call": "try"; "text": string; "selector": string; "within": string[] }
	| { "call": "end" };

// Whether the page looks different, looks the same, or shows nothing of what's styled now.
export type Shows = "shows" | "nothing" | "unshown";

interface Trying { "take": (text: string, selector: string, within: string[]) => Promise<Shows>; "end": () => void }

// How much of the ends of two paths is the same: a page's address says where a file is by its end alone.
function alike(one: string, other: string): number {
	const [names, others] = [one, other].map((path) => path.split("/").toReversed());
	const differs = names.findIndex((name, at) => name !== others[at]);

	return differs === -1
		? names.length
		: differs;
}

// The page's stylesheet that a file is: linked, or put there by Vite, which says which file it was.
function sheetOf(page: Document, path: string): HTMLElement | undefined {
	return [
		...page.querySelectorAll<HTMLElement>("link[rel~='stylesheet'], style[data-vite-dev-id]")
	]
		.map((element) => ({
			"element": element,
			"alike": alike(path, element.dataset["viteDevId"] ?? new URL((element as HTMLLinkElement).href).pathname)
		}))
		.filter((each) => each.alike > 0)
		.toSorted((one, other) => other.alike - one.alike)[0]
		?.element;
}

// (an address in it is from the stylesheet's, and it's in the page now)
const rebased = (text: string, base: string): string => text.replaceAll(/url\((["']?)(?!["']|data:|[a-z]+:\/\/|[#/])([^"')]+)\1\)/giu, (_whole, _quote, address: string) => `url("${new URL(address, base).href}")`);

function applies(page: Window, within: string[]): boolean {
	return within.every((prelude) => {
		const [kind] = prelude.slice(1).split(/[\s(]/u, 1);
		const condition = prelude.slice(kind.length + 1).trim();

		return kind === "layer" || (kind === "media" && page.matchMedia(condition).matches) || (kind === "supports" && (page as Window & typeof globalThis).CSS.supports(condition));
	});
}

// Whether what a selector styles is all there to be seen: one part of it out of view could be what changed.
function inView(page: Window, selector: string): boolean {
	let styled: Element[];

	try {
		styled = [
			...page.document.querySelectorAll(selector.replaceAll(/::[-\w]+(?:\([^)]*\))?/gu, "").trim() || "*")
		];
	} catch {
		return false;
	}

	return styled.length > 0 && styled.every((element) => {
		const { top, left, bottom, right, width, height } = element.getBoundingClientRect();

		return element === page.document.documentElement || element === page.document.body || (width > 0 && height > 0 && top >= 0 && left >= 0 && bottom <= page.innerHeight && right <= page.innerWidth);
	});
}

function placesOf(page: Document): string {
	return [
		...page.querySelectorAll("*")
	].map((element) => {
		const { x, y, width, height } = element.getBoundingClientRect();

		return `${String(x)} ${String(y)} ${String(width)} ${String(height)}`;
	}).join("\n");
}

function same(one: ImageData, other: ImageData): boolean {
	const [pixels, others] = [one, other].map(({ data }) => new Uint32Array(data.buffer));

	return pixels.length === others.length && pixels.every((pixel, at) => pixel === others[at]);
}

// The page as this tab shows it: the browser's own picture of the tab, which the person allows, and what of it is the
// frame's. A mark in the page's corner is turned as each is asked for, and one is of the page as it is now once it shows
// the mark so.
async function pictures(frame: HTMLIFrameElement) {
	const stream = await navigator.mediaDevices.getDisplayMedia({
		"video": { "frameRate": 60 },
		"preferCurrentTab": true
	} as DisplayMediaStreamOptions);
	const video = document.createElement("video");
	const page = frame.contentDocument;
	const mark = page.createElement("canvas");
	const held = page.createElement("style");
	let white = false;

	video.muted = true;
	video.srcObject = stream;
	mark.width = MARK;
	mark.height = MARK;
	mark.dataset["editorMark"] = "";
	// eslint-disable-next-line webawesome/no-css-in-strings -- the previewed page's, which is anyone's, held still while it's looked at
	held.textContent = "[data-editor-mark] { position: fixed !important; inset: 0 auto auto 0 !important; z-index: 2147483647 !important; display: block !important } *, *::before, *::after { animation-play-state: paused !important; transition: none !important; caret-color: transparent !important }";
	page.head.append(held);
	page.documentElement.append(mark);
	await video.play();

	function drawn(): ImageData | undefined {
		const scale = video.videoWidth / innerWidth;
		const { left, top, width, height } = frame.getBoundingClientRect();
		const context = new OffscreenCanvas(Math.round(width * scale), Math.round(height * scale)).getContext("2d", { "willReadFrequently": true });

		context.drawImage(video, -Math.round(left * scale), -Math.round(top * scale));

		const { "data": [red] } = context.getImageData(Math.floor(MARK * scale / 2), Math.floor(MARK * scale / 2), 1, 1);

		if ((red > 127) !== white) {
			return undefined;
		}

		context.clearRect(0, 0, Math.ceil(MARK * scale) + 1, Math.ceil(MARK * scale) + 1);

		return context.getImageData(0, 0, context.canvas.width, context.canvas.height);
	}

	return {
		"take": async function(): Promise<ImageData> {
			const context = mark.getContext("2d");

			white = !white;
			context.fillStyle = white
				? "white"
				: "black";
			context.fillRect(0, 0, MARK, MARK);

			return new Promise((resolve, reject) => {
				const late = setTimeout(() => {
					reject(new Error("The preview couldn't be seen. Share this tab when asked, and keep it, and the preview's window, in front."));
				}, SEEN_WITHIN_MS);

				video.requestVideoFrameCallback(function look() {
					const picture = drawn();

					if (picture === undefined) {
						video.requestVideoFrameCallback(look);
					} else {
						clearTimeout(late);
						resolve(picture);
					}
				});
			});
		},
		"stop": function() {
			for (const track of stream.getTracks()) {
				track.stop();
			}

			mark.remove();
			held.remove();
		}
	};
}

async function start(frame: HTMLIFrameElement | undefined, path: string, text: string): Promise<Trying> {
	if (frame === undefined) {
		throw new Error("No preview is open. Open the page that uses the stylesheet first.");
	}

	const { "contentWindow": page, "contentDocument": document } = frame;
	const sheet = document === null
		? undefined
		: sheetOf(document, path);

	if (sheet === undefined) {
		throw new Error(`The preview's page doesn't use ${path.split("/").at(-1)}.`);
	}

	const base = (sheet as HTMLLinkElement).href ?? document.URL;
	const ours = document.createElement("style");
	const put = (css: string): void => { ours.textContent = rebased(css, base); };
	// (asked first, while the browser still counts it as the person's own doing)
	const camera = await pictures(frame);

	function end(): void {
		camera.stop();
		ours.replaceWith(sheet);
	}

	try {
		const was = await camera.take();

		await new Promise((resolve) => {
			setTimeout(resolve, STILL_MS);
		});

		if (!same(was, await camera.take())) {
			throw new Error("The page changes by itself, so nothing it does can be told from what a style does.");
		}

		ours.media = (sheet as HTMLLinkElement).media;
		put(text);
		sheet.replaceWith(ours);

		if (!same(was, await camera.take())) {
			throw new Error("The page doesn't look as the stylesheet has it. Save it, reload the preview, and try again.");
		}

		const places = placesOf(document);
		let kept = text;

		return {
			"take": async function(without, selector, within) {
				const seen = applies(page, within) && inView(page, selector);

				put(without);

				const shows = placesOf(document) !== places || !same(was, await camera.take());

				if (!shows && seen) {
					kept = without;

					return "nothing";
				}

				put(kept);

				return shows
					? "shows"
					: "unshown";
			},
			"end": end
		};
	} catch (error) {
		end();

		throw error;
	}
}

export function installPreviewStyles(hub: Hub, frameOf: () => HTMLIFrameElement | undefined): void {
	let trying: Trying | undefined;

	serve(hub, PREVIEW_STYLES, async (args) => {
		const asked = args as PreviewStyles;

		if (asked.call === "try") {
			return trying.take(asked.text, asked.selector, asked.within);
		}

		trying?.end();
		trying = undefined;

		if (asked.call === "start") {
			using _ = log.span("editor.shell.preview-styles.start", { "path": asked.path });

			trying = await start(frameOf(), asked.path, asked.text);
		}

		return undefined;
	});
}
