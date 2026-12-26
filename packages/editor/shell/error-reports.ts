import type { ShellFeature } from "./feature";
import release from "editor:release";

interface Failure { "message": string; "stack"?: string; "source"?: string }

const REPORTS = 10;
const SAME_MS = 60_000;
const BREADCRUMBS = 10;

// The editor's own realms. What a program or a preview's page throws is the person's, and is never sent.
const OURS = new Set(["shell", "host", "workbench", "bridge", "sw", "bablr"]);

// (the browser saying it put off a resize)
const NOT_FAILURES = /^ResizeObserver loop/u;

export const errorReports: ShellFeature = {
	"start": ({ hub }) => {
		const breadcrumbs: string[] = [];
		const sent = new Map<string, number>();
		let reports = 0;
		// (a page torn down fails at what it was doing: production's were stores closing under it)
		let leaving = false;

		window.addEventListener("pagehide", () => { leaving = true; });
		window.addEventListener("pageshow", () => { leaving = false; });

		async function report(failure: Failure): Promise<void> {
			const key = `${failure.message}\n${failure.stack?.split("\n")[1] ?? ""}`;
			const now = Date.now();

			if (leaving || !OURS.has(failure.source) || NOT_FAILURES.test(failure.message) || reports >= REPORTS || now - (sent.get(key) ?? 0) < SAME_MS) {
				return;
			}

			sent.set(key, now);
			reports += 1;

			const session = await import("./session");

			if (!session.takesReports()) {
				return;
			}

			const id = await session.reportError({
				"name": /^(\w+):/u.exec(failure.stack ?? "")?.[1] ?? "Error",
				"message": failure.message,
				"stack": failure.stack,
				"source": failure.source,
				"release": release,
				"breadcrumbs": [...breadcrumbs]
			});

			// (one from before the workbench is up is said once it is)
			if (id !== undefined && await hub.whenInterested("error.reported", 60_000)) {
				hub.publish("error.reported", { "id": id });
			}
		}

		hub.subscribe("session.event", (data) => {
			const { name, error } = data as { "name": string; "error"?: Failure };

			if (name === "error" && error !== undefined) {
				void report(error).catch(() => undefined);
			} else if (breadcrumbs.at(-1) !== name) {
				breadcrumbs.push(name);
				breadcrumbs.splice(0, breadcrumbs.length - BREADCRUMBS);
			}
		});
	}
};
