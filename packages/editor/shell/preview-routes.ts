import type { Hub } from "@brianjenkins94/hub";
import type { RouteAnswer, Routed, RouteMatch } from "@brianjenkins94/playwright/route";
import { createRpcClient, serve } from "@brianjenkins94/hub";
import { matchesCrossed } from "@brianjenkins94/playwright/route";
import { isEntry } from "@brianjenkins94/util/env";
import { logger } from "@brianjenkins94/util/logger";
import { parseVirtual } from "../shared/virtual-path";

const log = logger({ "source": "shell" });

const WAIT_FOR_ONE_MS = 20_000;

const ANSWER_WITHIN_MS = 100_000;

// What nothing serves but a test's routes (coi-serviceworker.ts).
const TESTS_OWN = /^\/__test-(?:api|files)\//u;

// The addresses of a window and every frame in it this page can read (another origin's can't be): each where it is, and where
// it loaded, which its history can have moved it from.
function framesOf(window: Window): string[] {
	const addresses: string[] = [];

	try {
		addresses.push(window.location.href, ...window.performance.getEntriesByType("navigation").map((entry) => entry.name));
	} catch {
		return addresses;
	}

	// (`frames` is the window itself, indexed: not iterable)
	return [
		...addresses,
		...Array.from({ "length": window.frames.length }, (_, index) => framesOf(window.frames[index])).flat()
	];
}

export interface HeldRequest { "port": number; "clients": (string | undefined)[]; "url": string; "method": string; "headers": Record<string, string>; "body"?: string; "resourceType": string }

export interface PreviewRoutes {
	"routes": (page: string, matches: RouteMatch[]) => void;
	"routed": (page: string) => Promise<Routed[] | undefined>;
	"answer": (id: string, answer: RouteAnswer) => void;
	"release": (page: string) => void;
}

export function installPreviewRoutes(hub: Hub, windowOf: (page: string) => Window | null | undefined): PreviewRoutes {
	const rpc = createRpcClient(hub);
	const matchesOf = new Map<string, RouteMatch[]>();
	const queued = new Map<string, Routed[]>();
	const waiting = new Map<string, (held: Routed[] | undefined) => void>();
	const pending = new Map<string, (answer: RouteAnswer) => void>();
	const ownedBy = new Map<string, string>();
	let tab: string | undefined;

	// (the service worker asks a tab's routes as `playwright.route.<tab>`, as it asks its gate: served before it's told, and
	// again for the tab an editor that reloaded is)
	const tell = async (): Promise<void> => {
		const now = await rpc.request("virtual.tab", undefined, { "timeoutMs": 10_000 }) as string;

		if (now !== tab) {
			tab = now;
			serve(hub, `playwright.route.${now}`, hold);
		}

		hub.publish("playwright.routes", { "tab": now, "routing": matchesOf.size > 0 });
	};

	// (a service worker the browser restarted is a new one, told nothing: while there are routes, it's told as it links,
	// and not from inside the tap, which mustn't publish)
	hub.tap(function(event) {
		if (event.type === "topology" && matchesOf.size > 0) {
			queueMicrotask(function() {
				void tell();
			});
		}
	});

	const deliver = (page: string, held: Routed): void => {
		const waiter = waiting.get(page);

		if (waiter === undefined) {
			queued.set(page, [
				...queued.get(page) ?? [],
				held
			]);
		} else {
			waiting.delete(page);
			waiter([held]);
		}
	};

	const pageFor = (request: HeldRequest): string | undefined => {
		const here = [
			...matchesOf.keys()
		].filter((page) => {
			const href = windowOf(page)?.location.href;

			return href !== undefined && (parseVirtual(new URL(href).pathname)?.port ?? 0) === request.port;
		});

		// (a page's requests are its frames' too, as Playwright's routes are: the editor's workbench is a frame in it)
		const theOne = here.find(function(page) {
			const window = windowOf(page);

			return window !== undefined && window !== null && framesOf(window).some((address) => request.clients.includes(address));
		});

		// (a worker's request, as an extension's is, says no window it's from: one only a test can answer is the page's with a
		// route for it)
		if (request.port === 0) {
			return theOne ?? (TESTS_OWN.test(new URL(request.url).pathname)
				? here.find((page) => matchesOf.get(page).some((match) => matchesCrossed(match, request.url)))
				: undefined);
		}

		return theOne ?? here[0];
	};

	async function hold(args: unknown): Promise<RouteAnswer> {
		const request = args as HeldRequest;
		const page = pageFor(request);

		if (page === undefined || !(matchesOf.get(page) ?? []).some((match) => matchesCrossed(match, request.url))) {
			return { "continue": true };
		}

		return log.span("editor.shell.preview-routes.hold", { "op": request.method, "port": request.port, "type": request.resourceType }, async (span) => {
			const id = crypto.randomUUID();
			const answered = new Promise<RouteAnswer>((resolve) => {
				pending.set(id, resolve);
				setTimeout(() => {
					if (pending.delete(id)) {
						span.warn("no answer from the test's route: continued");
						resolve({ "continue": true });
					}
				}, ANSWER_WITHIN_MS);
			});

			ownedBy.set(id, page);
			deliver(page, {
				"id": id,
				"url": request.url,
				"method": request.method,
				"headers": request.headers,
				...request.body === undefined
					? {}
					: { "body": request.body },
				"resourceType": request.resourceType
			});

			const answer = await answered;

			span.end({ "answer": Object.keys(answer)[0] });

			return answer;
		});
	}

	return {
		"routes": (page, matches) => {
			if (matches.length === 0) {
				matchesOf.delete(page);
			} else {
				matchesOf.set(page, matches);
			}

			void tell();
		},
		"routed": async (page) => {
			const held = queued.get(page) ?? [];

			if (held.length > 0) {
				queued.delete(page);

				return held;
			}

			if (!matchesOf.has(page)) {
				return undefined;
			}

			return new Promise((resolve) => {
				waiting.get(page)?.([]);
				waiting.set(page, resolve);
				setTimeout(() => {
					if (waiting.get(page) === resolve) {
						waiting.delete(page);
						resolve([]);
					}
				}, WAIT_FOR_ONE_MS);
			});
		},
		"answer": (id, answer) => {
			ownedBy.delete(id);
			pending.get(id)?.(answer);
			pending.delete(id);
		},
		"release": (page) => {
			if (!matchesOf.delete(page) && !queued.has(page)) {
				return;
			}

			queued.delete(page);
			waiting.get(page)?.(undefined);
			waiting.delete(page);

			for (const [id, owner] of ownedBy) {
				if (owner === page) {
					ownedBy.delete(id);
					pending.get(id)?.({ "continue": true });
					pending.delete(id);
				}
			}

			void tell();
		}
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { createHub, pipe } = await import("@brianjenkins94/hub");

	// A service worker that starts after a test's routes were set, as one the browser restarted does, is told them.
	const shell = createHub({ "id": "shell" });

	serve(shell, "virtual.tab", () => "tab-1");
	installPreviewRoutes(shell, () => undefined).routes("page-1", [
		{ "glob": "**/api/**" }
	]);
	await new Promise(function(resolve) {
		setTimeout(resolve, 50);
	});

	const worker = createHub({ "id": "sw" });
	const told: unknown[] = [];

	worker.subscribe("playwright.routes", function(data) {
		told.push(data);
	});

	const [up, down] = pipe();

	await Promise.all([shell.link(up).ready, worker.link(down).ready]);

	for (const deadline = Date.now() + 5000; told.length === 0 && Date.now() < deadline;) {
		await new Promise(function(resolve) {
			setTimeout(resolve, 10);
		});
	}

	assert.deepEqual(told.at(-1), { "tab": "tab-1", "routing": true });
}
