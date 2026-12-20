import type { Hub } from "@brianjenkins94/hub";
import type { LogRecord } from "@brianjenkins94/util/logger";
import type { FromPage, PreviewSaid, Said } from "../shared/page-tap";
import { portTransport } from "@brianjenkins94/hub";
import { LOG_SUBJECT } from "@brianjenkins94/observability";
import { renderRecord } from "@brianjenkins94/util/logger";
import { PAGE_TAP, PREVIEW_SAID, PREVIEW_WINDOW } from "../shared/page-tap";

// The pages' end of it is their tap (shared/page-tap.ts). What each says goes to the editor's log under its window, for an
// agent, and to the workbench, for a person; an app that joins through the tap is linked until its page goes (D-56).
export function installPreviewReports(hub: Hub): void {
	const joined = new Map<string, () => void>();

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
