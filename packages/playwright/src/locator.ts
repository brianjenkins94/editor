/**
 * The API side of the editor's Playwright: `Page` and `Locator`, Playwright's names and behavior, over a driver that
 * runs an op where the page's DOM is (engine.ts `run`) — in the same realm (driver.ts `windowDriver`), or from a test in
 * the debugger by a request to the shell. A locator is its steps, nothing found until it's used; an action asks again
 * until its element can take it, or its timeout passes, as Playwright's auto-waiting does.
 */
import type { Action, ClickOptions, MouseButton, MouseMove, Op, Outcome, Step, TextMatch } from "./engine";
import type { Fetched, FetchInit } from "./request";
import type { Asked, Found } from "./expect";
import type { ReadFile, RouteAnswer, Routed, RouteEntry, RouteMatch, UrlMatcher } from "./route";
import { expecting, quoted } from "./expect";
import { APIRequestContext } from "./request";
import { crossing, handle, matches, Routes } from "./route";

/** Where a page's ops run, how it's navigated, and where its test's own requests are made (request.ts). */
export interface Size { "width": number; "height": number }

export interface Driver {
	"run": (op: Op) => Promise<Outcome>;
	"goto"?: (url: string) => Promise<void>;
	"reload"?: () => Promise<void>;
	/** What its addresses are relative to (Playwright's option). */
	"baseURL"?: string;
	/** Where the page is, now. */
	"url"?: () => string;
	/** The size its page is shown at, and shown at another; null is its window's own. */
	"viewportSize"?: () => Size | null;
	"setViewportSize"?: (size: Size) => Promise<void>;
	"title"?: () => Promise<string>;
	"fetch"?: (url: string, init: FetchInit) => Promise<Fetched>;
	/** A function's source run on the page with `arg`, what it returns. */
	"evaluate"?: (source: string, arg: unknown) => Promise<unknown>;
	/** What the page threw that nothing caught, since the last ask. */
	"errors"?: () => Promise<string[]>;
	/** The page done with. */
	"close"?: () => Promise<void>;
	/** The routes' URLs (route.ts): what of the page's requests to hold for them; none, nothing held. */
	"routes"?: (matches: RouteMatch[]) => Promise<void>;
	/** The requests held for the routes since the last ask, waiting a while for one; undefined once the page is done with. */
	"routed"?: () => Promise<Routed[] | undefined>;
	/** A held request answered. */
	"answer"?: (id: string, answer: RouteAnswer) => Promise<void>;
	/** A file of the run's, which a route is fulfilled with. */
	"read"?: ReadFile;
}

/** A timeout passing, as Playwright's TimeoutError. */
export class TimeoutError extends Error {
	public override name = "TimeoutError";
}

type Text = string | RegExp;

/** A text to match, as it crosses to the page: a RegExp as its source and flags. */
function textMatch(text: Text): TextMatch {
	return typeof text === "string" ? text : { "source": text.source, "flags": text.flags };
}

const shown = (text: Text): string => (typeof text === "string" ? quoted(text) : String(text));

// What an assertion asks of what `steps` find.
const asking = (driver: Driver, steps: Step[]) => async (asked: Asked): Promise<Found> => {
	const outcome = await driver.run({ "steps": steps, "action": "expect", "args": [asked] });

	return "error" in outcome ? { "refused": outcome.error } : (outcome as { "value": Found }).value;
};

/** How long to wait between asks: soon at first, then less often — as Playwright polls. */
const BACKOFF = [0, 20, 50, 100, 100, 250, 500];

/** Ask `driver` to run `op` until it's done or `timeout` ms pass: its value, or an error naming `what` and why it waited. */
async function untilDone(driver: Driver, op: Op, timeout: number, what: string): Promise<unknown> {
	const deadline = Date.now() + timeout;
	let why: string;

	for (let attempt = 0; ; attempt += 1) {
		const outcome = await driver.run(op);

		if ("error" in outcome) {
			throw new Error(`${what}: ${outcome.error}`);
		}

		if (outcome.done) {
			return outcome.value;
		}

		why = (outcome as { "why": string }).why;

		if (Date.now() >= deadline) {
			throw new TimeoutError(`${what}: timeout ${String(timeout)}ms exceeded — ${why}`);
		}

		await new Promise((resolve) => {
			setTimeout(resolve, Math.min(BACKOFF[Math.min(attempt, BACKOFF.length - 1)], Math.max(0, deadline - Date.now())));
		});
	}
}

interface RoleOptions { "name"?: Text; "exact"?: boolean; "checked"?: boolean; "disabled"?: boolean; "expanded"?: boolean; "includeHidden"?: boolean; "level"?: number; "pressed"?: boolean; "selected"?: boolean }
interface FilterOptions { "hasText"?: Text; "hasNotText"?: Text; "has"?: Locator; "hasNot"?: Locator; "visible"?: boolean }
interface ActionOptions { "timeout"?: number; "force"?: boolean }
interface PointerOptions extends ActionOptions, ClickOptions { "noWaitAfter"?: boolean }

/** What finds locators — a page, or a locator within which to look. */
abstract class Finder {
	protected abstract readonly driver: Driver;
	protected abstract readonly page: Page;
	protected abstract readonly steps: Step[];
	protected abstract readonly description: string;

	/** A locator `steps` further on, described as `more` further. */
	protected abstract further(steps: Step[], more: string): Locator;

	public locator(selector: string | Locator, options: FilterOptions = {}): Locator {
		const steps = typeof selector === "string" ? [{ "kind": "css", "selector": selector } as Step] : selector.steps;
		const more = typeof selector === "string" ? `locator(${quoted(selector)})` : `locator(${selector.description})`;
		const filtered = filterStep(options);

		return this.further(filtered === undefined ? steps : [...steps, filtered], more);
	}

	/** Into an iframe's document, as Playwright's: what it finds is in that frame. */
	public frameLocator(selector: string): FrameLocator {
		return new FrameLocator(this.driver, this.page, [...this.steps, { "kind": "css", "selector": selector }], `${this.description}.frameLocator(${quoted(selector)})`);
	}

	public getByRole(role: string, options: RoleOptions = {}): Locator {
		const { name, ...rest } = options;

		return this.further([{ "kind": "role", "role": role, ...rest, ...name === undefined ? {} : { "name": textMatch(name) } }], `getByRole(${quoted(role)}${name === undefined ? "" : `, { name: ${shown(name)} }`})`);
	}

	public getByText(text: Text, options: { "exact"?: boolean } = {}): Locator {
		return this.further([{ "kind": "text", "text": textMatch(text), ...options }], `getByText(${shown(text)})`);
	}

	public getByLabel(text: Text, options: { "exact"?: boolean } = {}): Locator {
		return this.further([{ "kind": "label", "text": textMatch(text), ...options }], `getByLabel(${shown(text)})`);
	}

	public getByPlaceholder(text: Text, options: { "exact"?: boolean } = {}): Locator {
		return this.further([{ "kind": "placeholder", "text": textMatch(text), ...options }], `getByPlaceholder(${shown(text)})`);
	}

	public getByAltText(text: Text, options: { "exact"?: boolean } = {}): Locator {
		return this.further([{ "kind": "altText", "text": textMatch(text), ...options }], `getByAltText(${shown(text)})`);
	}

	public getByTitle(text: Text, options: { "exact"?: boolean } = {}): Locator {
		return this.further([{ "kind": "title", "text": textMatch(text), ...options }], `getByTitle(${shown(text)})`);
	}

	public getByTestId(id: Text): Locator {
		return this.further([{ "kind": "testId", "id": textMatch(id) }], `getByTestId(${shown(id)})`);
	}
}

function filterStep(options: FilterOptions): Step | undefined {
	const { hasText, hasNotText, has, hasNot, visible } = options;

	if (hasText === undefined && hasNotText === undefined && has === undefined && hasNot === undefined && visible === undefined) {
		return undefined;
	}

	return {
		"kind": "filter",
		...hasText === undefined ? {} : { "hasText": textMatch(hasText) },
		...hasNotText === undefined ? {} : { "hasNotText": textMatch(hasNotText) },
		...has === undefined ? {} : { "has": has.steps },
		...hasNot === undefined ? {} : { "hasNot": hasNot.steps },
		...visible === undefined ? {} : { "visible": visible }
	};
}

interface ButtonOptions { "button"?: MouseButton; "clickCount"?: number }

// Playwright's Mouse: where it is on its page, and which of its buttons are down. (`modifiers` are the keyboard's, held)
class Mouse {
	private readonly driver: Driver;
	private readonly modifiers: Set<string>;
	private at = { "x": 0, "y": 0 };
	private readonly held = new Set<MouseButton>();

	public constructor(driver: Driver, modifiers: Set<string>) {
		this.driver = driver;
		this.modifiers = modifiers;
	}

	private async send(type: MouseMove["type"], more: Partial<MouseMove> = {}): Promise<void> {
		await untilDone(this.driver, { "steps": [], "action": "mouse", "args": [{ "type": type, ...this.at, "held": [...this.held], "modifiers": [...this.modifiers], ...more } satisfies MouseMove] }, 0, `page.mouse.${type}`);
	}

	public async move(x: number, y: number, { steps = 1 }: { "steps"?: number } = {}): Promise<void> {
		const from = this.at;

		for (let step = 1; step <= steps; step += 1) {
			this.at = { "x": from.x + (x - from.x) * step / steps, "y": from.y + (y - from.y) * step / steps };
			await this.send("move");
		}
	}

	public async down({ button = "left", clickCount = 1 }: ButtonOptions = {}): Promise<void> {
		this.held.add(button);
		await this.send("down", { "button": button, "count": clickCount });
	}

	public async up({ button = "left", clickCount = 1 }: ButtonOptions = {}): Promise<void> {
		this.held.delete(button);
		await this.send("up", { "button": button, "count": clickCount });
	}

	public async click(x: number, y: number, { button = "left", clickCount = 1, delay = 0 }: ButtonOptions & { "delay"?: number } = {}): Promise<void> {
		const wait = async (): Promise<void> => {
			if (delay > 0) {
				await new Promise((resolve) => {
					setTimeout(resolve, delay);
				});
			}
		};

		await this.move(x, y);

		for (let count = 1; count <= clickCount; count += 1) {
			await this.down({ "button": button, "clickCount": count });
			await wait();
			await this.up({ "button": button, "clickCount": count });

			if (count < clickCount) {
				await wait();
			}
		}
	}

	public async dblclick(x: number, y: number, options: { "button"?: MouseButton; "delay"?: number } = {}): Promise<void> {
		await this.click(x, y, { ...options, "clickCount": 2 });
	}

	public async wheel(deltaX: number, deltaY: number): Promise<void> {
		await this.send("wheel", { "deltaX": deltaX, "deltaY": deltaY });
	}
}

const MODIFIERS = new Set(["Alt", "Control", "ControlOrMeta", "Meta", "Shift"]);

// Playwright's Keyboard: typed on whatever has the focus, with the keys put down and not let go of yet.
class Keyboard {
	private readonly driver: Driver;
	private readonly modifiers: Set<string>;
	private readonly pressed = new Set<string>();

	public constructor(driver: Driver, modifiers: Set<string>) {
		this.driver = driver;
		this.modifiers = modifiers;
	}

	private async send(call: "press" | "type" | "insertText" | "down" | "up", text: string, repeat = false): Promise<void> {
		await untilDone(this.driver, { "steps": [], "action": "keyboard", "args": [call, text, [...this.modifiers], repeat] }, 0, `page.keyboard.${call}`);
	}

	public async press(key: string): Promise<void> {
		await this.send("press", key);
	}

	public async type(text: string): Promise<void> {
		await this.send("type", text);
	}

	public async insertText(text: string): Promise<void> {
		await this.send("insertText", text);
	}

	public async down(key: string): Promise<void> {
		if (MODIFIERS.has(key)) {
			this.modifiers.add(key);
		}

		const repeat = this.pressed.has(key);

		this.pressed.add(key);
		await this.send("down", key, repeat);
	}

	public async up(key: string): Promise<void> {
		this.modifiers.delete(key);
		this.pressed.delete(key);
		await this.send("up", key);
	}
}

/** Playwright's Page: where locators start, and how it's navigated. */
export class Page extends Finder {
	protected readonly page: Page = this;
	protected readonly steps: Step[] = [];
	protected readonly description = "page";
	/** How long an action or a wait takes before it fails (Playwright's `setDefaultTimeout`). */
	public timeout = 5000;
	protected readonly driver: Driver;
	/** Its test's own HTTP requests, relative to where the page is (Playwright's `page.request`). */
	public readonly request: APIRequestContext;
	/** The keyboard's keys held, which what's done meanwhile is done with. */
	public readonly modifiers = new Set<string>();
	public readonly mouse: Mouse;
	public readonly keyboard: Keyboard;

	public constructor(driver: Driver) {
		super();
		this.driver = driver;
		this.mouse = new Mouse(driver, this.modifiers);
		this.keyboard = new Keyboard(driver, this.modifiers);
		this.request = new APIRequestContext(async (url, init) => {
			if (driver.fetch === undefined) {
				throw new Error("page.request: this page can't make requests");
			}

			return driver.fetch(url, init);
		}, async () => this.url());
	}

	// What `fn` returns on the page, once it's truthy, asked again every 100 ms, as Playwright's polls; Playwright's returns
	// its handle, this the value.
	public async waitForFunction<T>(fn: ((arg: never) => T) | string, arg?: unknown, options: { "timeout"?: number } = {}): Promise<T> {
		const timeout = options.timeout ?? this.timeout;
		const until = Date.now() + timeout;

		for (;;) {
			const value = await this.evaluate(fn, arg);

			// (truthy, as Playwright waits for)
			if (value) {
				return value;
			}

			if (Date.now() >= until) {
				throw new TimeoutError(`page.waitForFunction: timeout ${String(timeout)}ms exceeded`);
			}

			await this.waitForTimeout(100);
		}
	}

	// The page's document, made of `html`, its scripts run, as Playwright's setContent makes it. (Page's own scripts go to
	// the page as source: a function of the editor's carries its coverage's counters, which the page hasn't)
	public async setContent(html: string): Promise<void> {
		await this.script("(content) => { document.open(); document.write(content); document.close(); }", html);
	}

	// A script added to the page's head, which runs as it's added; Playwright's returns its handle, this nothing.
	public async addScriptTag(options: { "content"?: string; "url"?: string; "path"?: string; "type"?: string }): Promise<void> {
		if (options.content === undefined) {
			throw new Error("Not yet implemented.");
		}

		await this.script("({ content, type }) => { const script = document.createElement(\"script\"); script.textContent = content; if (type !== undefined) { script.type = type; } document.head.append(script); }", { "content": options.content, "type": options.type });
	}

	protected further(steps: Step[], more: string): Locator {
		return new Locator(this.driver, this, steps, more);
	}

	public setDefaultTimeout(timeout: number): void {
		this.timeout = timeout;
	}

	public async goto(url: string): Promise<void> {
		if (this.driver.goto === undefined) {
			throw new Error("page.goto: this page can't be navigated");
		}

		await this.andHeard(this.driver.goto(url));
	}

	public async reload(): Promise<void> {
		if (this.driver.reload === undefined) {
			throw new Error("page.reload: this page can't be navigated");
		}

		await this.andHeard(this.driver.reload());
	}

	public url(): string {
		return this.driver.url === undefined ? "" : this.driver.url();
	}

	public viewportSize(): Size | null {
		return this.driver.viewportSize?.() ?? null;
	}

	public async setViewportSize(size: Size): Promise<void> {
		if (this.driver.setViewportSize === undefined) {
			throw new Error("page.setViewportSize: this page can't be sized");
		}

		await this.driver.setViewportSize(size);
	}

	public async title(): Promise<string> {
		return this.driver.title === undefined ? "" : this.driver.title();
	}

	/** It being somewhere `url` matches, waited for; the page there has loaded, as whatever sends it there waits for. */
	public async waitForURL(url: UrlMatcher, { timeout = this.timeout }: { "timeout"?: number } = {}): Promise<void> {
		for (const until = Date.now() + timeout; !matches(url, this.url(), this.driver.baseURL);) {
			if (timeout > 0 && Date.now() >= until) {
				throw new TimeoutError(`page.waitForURL: timeout ${String(timeout)}ms exceeded — it's at ${this.url()}`);
			}

			await this.waitForTimeout(50);
		}
	}

	// (what Playwright's `expect` knows a page by, and asks of it: its address is the one it's served at, which the page's own
	// window doesn't have)
	public readonly _apiName = "Page";

	public context(): { "_options": { "baseURL"?: string } } {
		return { "_options": { "baseURL": this.driver.baseURL } };
	}

	public mainFrame(): { "waitForURL": Page["waitForURL"]; "_expect": Locator["_expect"] } {
		const ask = asking(this.driver, []);
		const askAddress = async ({ expectedText: [{ string, regexSource, regexFlags, ignoreCase }] }: Asked): Promise<Found> => {
			const cased = (text: string): string => (ignoreCase === true ? text.toLowerCase() : text);
			const url = this.url();

			return {
				"matches": regexSource === undefined ? cased(url) === cased(string) : new RegExp(regexSource, ignoreCase === true && !regexFlags.includes("i") ? regexFlags + "i" : regexFlags).test(url),
				"received": { "value": url },
				"resolved": "the page's address"
			};
		};

		return {
			"waitForURL": async (...given) => this.waitForURL(...given),
			"_expect": async (expression, options) => expecting(expression === "to.have.url" ? askAddress : ask, undefined, expression, options)
		};
	}

	public async waitForTimeout(ms: number): Promise<void> {
		await new Promise((resolve) => {
			setTimeout(resolve, ms);
		});
	}

	private readonly listeners = new Map<string, Set<(value: unknown) => void>>();

	/** Playwright's events, of which a page's uncaught errors (`pageerror`, each an Error), heard as the page is next asked anything. */
	public on(event: string, listener: (value: unknown) => void): this {
		const heard = this.listeners.get(event) ?? new Set();

		heard.add(listener);
		this.listeners.set(event, heard);

		return this;
	}

	public off(event: string, listener: (value: unknown) => void): this {
		this.listeners.get(event)?.delete(listener);

		return this;
	}

	private async heard(): Promise<void> {
		if (this.driver.errors === undefined || (this.listeners.get("pageerror")?.size ?? 0) === 0) {
			return;
		}

		for (const message of await this.driver.errors()) {
			for (const listener of this.listeners.get("pageerror") ?? []) {
				listener(new Error(message));
			}
		}
	}

	private async andHeard<T>(work: Promise<T>): Promise<T> {
		try {
			return await work;
		} finally {
			await this.heard();
		}
	}

	private async script(source: string, arg: unknown): Promise<unknown> {
		if (this.driver.evaluate === undefined) {
			throw new Error("page.evaluate: this page can't run code");
		}

		return this.andHeard(this.driver.evaluate(source, arg));
	}

	public async evaluate<T>(fn: ((arg: never) => T) | string, arg?: unknown): Promise<T> {
		if (this.driver.evaluate === undefined) {
			throw new Error("page.evaluate: this page can't run code");
		}

		const source = typeof fn === "function" ? String(fn) : `() => (${fn})`;

		return this.andHeard(this.driver.evaluate(source, arg) as Promise<T>);
	}

	/** The first element `selector` finds, once it's there (and visible, unless another `state`); Playwright's returns its handle, this nothing. */
	public async waitForSelector(selector: string, options: { "state"?: "attached" | "detached" | "visible" | "hidden"; "timeout"?: number } = {}): Promise<void> {
		await this.andHeard(this.locator(selector).first().waitFor(options));
	}

	public async click(selector: string, options: PointerOptions = {}): Promise<void> {
		await this.andHeard(this.locator(selector).first().click(options));
	}

	public async textContent(selector: string, options: ActionOptions = {}): Promise<string | null> {
		return this.andHeard(this.locator(selector).first().textContent(options));
	}

	private readonly routes = new Routes();
	/** Its context's: its own come before them. */
	private inherited: Routes | undefined;
	private answering = false;

	/** Playwright's `page.route`: the page's requests `url` matches handled by `handler` (route.ts), `times` of them or all. */
	public async route(url: UrlMatcher, handler: RouteEntry["handler"], options: { "times"?: number } = {}): Promise<void> {
		if (this.driver.routes === undefined || this.driver.routed === undefined || this.driver.answer === undefined) {
			throw new Error("page.route: this page's requests can't be routed");
		}

		this.routes.add(url, handler, options.times);
		await this.routesChanged();
	}

	/** Its routes for `url` taken away: `handler`'s, or every one. */
	public async unroute(url: UrlMatcher, handler?: RouteEntry["handler"]): Promise<void> {
		this.routes.remove(url, handler);
		await this.routesChanged();
	}

	public async unrouteAll(): Promise<void> {
		this.routes.keep(() => false);
		await this.routesChanged();
	}

	/** Its context's routes, as they are now (route.ts's contextRoutes). */
	public async inherit(routes: Routes): Promise<void> {
		this.inherited = routes;
		await this.routesChanged();
	}

	private everyRoute(): RouteEntry[] {
		return [...this.inherited?.entries ?? [], ...this.routes.entries];
	}

	private async routesChanged(): Promise<void> {
		for (const each of [this.routes, this.inherited]) {
			each?.keep(({ left }) => left > 0);
		}

		await this.driver.routes?.(this.everyRoute().map(({ url }) => crossing(url)));

		if (!this.answering && this.everyRoute().length > 0) {
			this.answering = true;
			void this.answerHeld();
		}
	}

	/** While it has routes: what's held for them, each answered by them as it comes. */
	private async answerHeld(): Promise<void> {
		try {
			while (!this.closed && this.everyRoute().length > 0) {
				const held = await this.driver.routed?.();

				if (held === undefined) {
					break;
				}

				for (const each of held) {
					void handle(this.everyRoute(), each, undefined, this.driver.read).then(async (answer) => {
						await this.driver.answer?.(each.id, answer);

						if (this.everyRoute().some(({ left }) => left <= 0)) {
							await this.routesChanged();
						}
					});
				}
			}
		} finally {
			this.answering = false;
		}
	}

	private closed = false;

	public isClosed(): boolean {
		return this.closed;
	}

	/** Done with: closing it again does nothing, as Playwright's. */
	public async close(): Promise<void> {
		if (this.closed) {
			return;
		}

		await this.heard();
		this.closed = true;
		await this.driver.close?.();
	}
}

/** Playwright's FrameLocator: a way into an iframe, whose locators find what's in its document. An iframe not there yet, or
 *  not loaded, finds nothing yet, so what's asked of them waits as any locator's does. */
class FrameLocator extends Finder {
	protected readonly driver: Driver;
	protected readonly page: Page;
	/** The iframe's steps, before going into it. */
	private readonly frame: Step[];
	protected readonly description: string;

	public constructor(driver: Driver, page: Page, frame: Step[], description: string) {
		super();
		this.driver = driver;
		this.page = page;
		this.frame = frame;
		this.description = description;
	}

	protected get "steps"(): Step[] {
		return [...this.frame, { "kind": "frame" }];
	}

	protected further(steps: Step[], more: string): Locator {
		return new Locator(this.driver, this.page, [...this.steps, ...steps], `${this.description}.${more}`);
	}

	public first(): FrameLocator {
		return this.nth(0);
	}

	public last(): FrameLocator {
		return this.nth(-1);
	}

	public nth(index: number): FrameLocator {
		return new FrameLocator(this.driver, this.page, [...this.frame, { "kind": "nth", "index": index }], `${this.description}.nth(${String(index)})`);
	}
}

/** Playwright's Locator: a way to find elements on a page, and what can be done with what it finds. */
export class Locator extends Finder {
	protected readonly driver: Driver;
	protected readonly page: Page;
	public readonly steps: Step[];
	public readonly description: string;

	public constructor(driver: Driver, page: Page, steps: Step[], description: string) {
		super();
		this.driver = driver;
		this.page = page;
		this.steps = steps;
		this.description = description;
	}

	protected further(steps: Step[], more: string): Locator {
		return new Locator(this.driver, this.page, [...this.steps, ...steps], `${this.description}.${more}`);
	}

	public override toString(): string {
		return this.description;
	}

	// (what Playwright's `expect` knows a locator by, and asks of it)
	public readonly _apiName = "Locator";

	public get "_selector"(): string {
		return this.description;
	}

	public async _expect(expression: string, options: Parameters<typeof expecting>[3]): Promise<object> {
		return expecting(asking(this.driver, this.steps), this.description, expression, options);
	}

	public first(): Locator {
		return this.further([{ "kind": "nth", "index": 0 }], "first()");
	}

	public last(): Locator {
		return this.further([{ "kind": "nth", "index": -1 }], "last()");
	}

	public nth(index: number): Locator {
		return this.further([{ "kind": "nth", "index": index }], `nth(${String(index)})`);
	}

	public filter(options: FilterOptions): Locator {
		const step = filterStep(options);

		return step === undefined ? this : this.further([step], "filter(…)");
	}

	/** What it finds, and what `other` does. */
	public or(other: Locator): Locator {
		return this.further([{ "kind": "or", "steps": other.steps }], `or(${other.description})`);
	}

	/** What `fn` returns of the element, run on the page. */
	public async evaluate<T>(fn: ((element: never, arg: never) => T) | string, arg?: unknown, options: ActionOptions = {}): Promise<Awaited<T>> {
		return await this.waited("evaluate", [typeof fn === "function" ? String(fn) : `() => (${fn})`, arg], options) as Awaited<T>;
	}

	/** What `fn` returns of every element it finds now, none too, run on the page. */
	public async evaluateAll<T>(fn: ((elements: never, arg: never) => T) | string, arg?: unknown): Promise<Awaited<T>> {
		return await this.now("evaluateAll", [typeof fn === "function" ? String(fn) : `() => (${fn})`, arg]) as Awaited<T>;
	}

	/** Ask once (no waiting): an answer that's true now, or not (isVisible, count…). */
	private async now(action: Action, args: unknown[] = []): Promise<unknown> {
		const outcome = await this.driver.run({ "steps": this.steps, "action": action, "args": args });

		if ("error" in outcome) {
			throw new Error(`${this.description}.${action}: ${outcome.error}`);
		}

		return outcome.done ? outcome.value : undefined;
	}

	/** Ask until it's done: an action, or a read that needs its element there. */
	private async waited(action: Action, args: unknown[] = [], options: ActionOptions = {}): Promise<unknown> {
		return untilDone(this.driver, { "steps": this.steps, "action": action, "args": args, ...options.force === undefined ? {} : { "force": options.force } }, options.timeout ?? this.page.timeout, `${this.description}.${action}`);
	}

	public async count(): Promise<number> {
		return await this.now("count") as number;
	}

	public async all(): Promise<Locator[]> {
		return Array.from({ "length": await this.count() }, (_, index) => this.nth(index));
	}

	public async allTextContents(): Promise<string[]> {
		return await this.now("allTextContents") as string[];
	}

	public async allInnerTexts(): Promise<string[]> {
		return await this.now("allInnerTexts") as string[];
	}

	public async isVisible(): Promise<boolean> {
		return await this.now("isVisible") === true;
	}

	public async isHidden(): Promise<boolean> {
		return await this.now("isHidden") !== false;
	}

	public async isEnabled(options: ActionOptions = {}): Promise<boolean> {
		return await this.waited("isEnabled", [], options) as boolean;
	}

	public async isDisabled(options: ActionOptions = {}): Promise<boolean> {
		return await this.waited("isDisabled", [], options) as boolean;
	}

	public async isChecked(options: ActionOptions = {}): Promise<boolean> {
		return await this.waited("isChecked", [], options) as boolean;
	}

	public async isEditable(options: ActionOptions = {}): Promise<boolean> {
		return await this.waited("isEditable", [], options) as boolean;
	}

	public async textContent(options: ActionOptions = {}): Promise<string | null> {
		return await this.waited("textContent", [], options) as string | null;
	}

	public async innerText(options: ActionOptions = {}): Promise<string> {
		return await this.waited("innerText", [], options) as string;
	}

	public async innerHTML(options: ActionOptions = {}): Promise<string> {
		return await this.waited("innerHTML", [], options) as string;
	}

	/** What it says to assistive technology: each role in it, with its name and states, and text, as YAML. */
	public async ariaSnapshot(options: ActionOptions = {}): Promise<string> {
		return await this.waited("ariaSnapshot", [], options) as string;
	}

	public async inputValue(options: ActionOptions = {}): Promise<string> {
		return await this.waited("inputValue", [], options) as string;
	}

	public async getAttribute(name: string, options: ActionOptions = {}): Promise<string | null> {
		return await this.waited("getAttribute", [name], options) as string | null;
	}

	public async boundingBox(options: ActionOptions = {}): Promise<{ "x": number; "y": number; "width": number; "height": number } | null> {
		return await this.waited("boundingBox", [], options) as { "x": number; "y": number; "width": number; "height": number } | null;
	}

	private async pointed(action: "click" | "dblclick" | "hover", { timeout, force, noWaitAfter, ...options }: PointerOptions): Promise<void> {
		const { button = "left", clickCount = 1, modifiers = [...this.page.modifiers], position, ...others } = options as ClickOptions;
		const [unknown] = Object.keys(others);

		// (said, rather than a click made without it)
		if (unknown !== undefined) {
			throw new Error(`Not yet implemented: ${action}'s ${unknown}.`);
		}

		await this.waited(action, [{ "button": button, "clickCount": action === "hover" ? 0 : clickCount, "modifiers": modifiers, "held": [...this.page.modifiers], "position": position } satisfies ClickOptions], { "timeout": timeout, "force": force });
	}

	public async click(options: PointerOptions = {}): Promise<void> {
		await this.pointed("click", options);
	}

	public async dblclick(options: PointerOptions = {}): Promise<void> {
		await this.pointed("dblclick", options);
	}

	public async hover(options: PointerOptions = {}): Promise<void> {
		await this.pointed("hover", options);
	}

	public async focus(options: ActionOptions = {}): Promise<void> {
		await this.waited("focus", [], options);
	}

	public async blur(options: ActionOptions = {}): Promise<void> {
		await this.waited("blur", [], options);
	}

	public async fill(value: string, options: ActionOptions = {}): Promise<void> {
		await this.waited("fill", [value], options);
	}

	public async clear(options: ActionOptions = {}): Promise<void> {
		await this.waited("clear", [], options);
	}

	public async press(key: string, options: ActionOptions = {}): Promise<void> {
		await this.waited("press", [key, [...this.page.modifiers]], options);
	}

	public async pressSequentially(text: string, options: ActionOptions = {}): Promise<void> {
		await this.waited("pressSequentially", [text, [...this.page.modifiers]], options);
	}

	public async check(options: ActionOptions = {}): Promise<void> {
		await this.waited("check", [], options);
	}

	public async uncheck(options: ActionOptions = {}): Promise<void> {
		await this.waited("uncheck", [], options);
	}

	public async setChecked(checked: boolean, options: ActionOptions = {}): Promise<void> {
		await this.waited(checked ? "check" : "uncheck", [], options);
	}

	public async selectOption(values: string | string[] | { "value"?: string; "label"?: string; "index"?: number } | Array<{ "value"?: string; "label"?: string; "index"?: number }>, options: ActionOptions = {}): Promise<string[]> {
		return await this.waited("selectOption", [values], options) as string[];
	}

	public async dispatchEvent(type: string, init: Record<string, unknown> = {}, options: ActionOptions = {}): Promise<void> {
		await this.waited("dispatchEvent", [type, init], options);
	}

	public async scrollIntoViewIfNeeded(options: ActionOptions = {}): Promise<void> {
		await this.waited("scrollIntoViewIfNeeded", [], options);
	}

	public async waitFor(options: { "state"?: "attached" | "detached" | "visible" | "hidden"; "timeout"?: number } = {}): Promise<void> {
		await untilDone(this.driver, { "steps": this.steps, "action": "waitFor", "args": [{ "state": options.state ?? "visible" }] }, options.timeout ?? this.page.timeout, `${this.description}.waitFor`);
	}
}
