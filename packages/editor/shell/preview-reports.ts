import type { Hub } from "@brianjenkins94/hub";
import type { LogRecord } from "@brianjenkins94/util/logger";
import type { FailedChoice, FromPage, PreviewFailed, PreviewSaid, Said } from "../shared/page-tap";
import { actionCallout } from "@brianjenkins94/action-callout";
import { portTransport, serve } from "@brianjenkins94/hub";
import { LOG_SUBJECT } from "@brianjenkins94/observability";
import { renderRecord } from "@brianjenkins94/util/logger";
import { PAGE_TAP, PREVIEW_FAILED, PREVIEW_SAID, PREVIEW_WINDOW } from "../shared/page-tap";

// The pages' end of it is their tap (shared/page-tap.ts). What each says goes to the editor's log under its window, for an
// agent, and to the workbench, for a person; an app that joins through the tap is linked until its page goes (D-56).
// `bodyOf`: what shows a window's page, which what's docked under goes in.
export function installPreviewReports(hub: Hub, bodyOf: (window: string) => HTMLElement | undefined): void {
	const joined = new Map<string, () => void>();
	const failed = new Map<string, () => void>();

	// A page that failed says so where it is, until that's answered or it goes: it may be showing nothing at all.
	serve(hub, PREVIEW_FAILED, async function(args) {
		const { window, label, place } = args as PreviewFailed;
		const { promise, resolve } = Promise.withResolvers<FailedChoice | undefined>();
		const callout = actionCallout({
			"label": label,
			"variant": "danger",
			"onChoose": (event) => { resolve((event as CustomEvent<FailedChoice>).detail); }
		});

		callout.choices = [
			...place === undefined
				? []
				: [
						{ "value": "open", "label": `Open ${place}`, "appearance": "filled" }
					],
			{ "value": "console", "label": "Show its console", "appearance": "filled" },
			{ "value": "dismiss", "label": "Dismiss", "appearance": "plain", "hint": "Until the page loads again" }
		];
		failed.set(window, () => { resolve(undefined); });
		bodyOf(window)?.append(callout);

		try {
			return await promise;
		} finally {
			callout.remove();
		}
	});

	const show = (window: string, said?: Said): void => {
		hub.publish(PREVIEW_SAID, { "window": window, "said": said } satisfies PreviewSaid);
	};

	const leave = (window: string): void => {
		joined.get(window)?.();
		joined.delete(window);
	};

	// (an app's own record is in the editor's log as it came: only the person's is made of it)
	const ofApp = (window: string) => (record: LogRecord): void => {
		show(window, {
			"level": record.level === "fatal"
				? "error"
				: record.level === "trace"
					? "debug"
					: record.level,
			"message": renderRecord({ ...record, "attrs": record.attrs ?? {} })
		});
	};

	globalThis.addEventListener("message", function({ data, origin, ports }: MessageEvent) {
		const message = (data as Record<string, FromPage | undefined> | null)?.[PAGE_TAP];

		if (origin !== location.origin || message?.window.startsWith(PREVIEW_WINDOW) !== true) {
			return;
		}

		const { window } = message;

		if ("said" in message) {
			const { level, "message": text, uncaught, frame } = message.said;

			hub.publish(`${LOG_SUBJECT}.${window}`, {
				"kind": "log",
				"level": level,
				"message": text,
				"context": { "source": window },
				"time": Date.now(),
				"depth": 0,
				"attrs": { ...uncaught, "frame": frame }
			});
			show(window, message.said);
		} else if ("gone" in message) {
			failed.get(window)?.();
			failed.delete(window);
			leave(window);
			show(window);
		} else {
			leave(window);
			void import("../shared/preview-app").then(function({ joinApp }) {
				joined.set(window, joinApp(hub, portTransport(ports[0]), window, ofApp(window)));
			});
		}
	});
}
