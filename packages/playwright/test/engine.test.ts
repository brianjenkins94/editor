import type { Browser, Locator as PlaywrightLocator, Page as PlaywrightPage } from "playwright";
import assert from "node:assert/strict";
import { stripTypeScriptTypes } from "node:module";
import { after, before, test } from "node:test";

import * as path from "node:path";
import * as url from "node:url";
import * as fs from "@brianjenkins94/util/fs";
import { launchChromium } from "@brianjenkins94/util/playwright/chromium";
import { createRequire } from "node:module";

const { Page, expectOf, TimeoutError } = await import("../src");
const { expectModule, pageScript } = await import("../src/page-script");

// (as the editor's build hands it over: a module of its own)
async function madeExpect() {
	const folder = await fs.mkdtemp(path.join(fs.tmpdir(), "expect-"));

	try {
		await fs.writeFile(path.join(folder, "expect.mjs"), expectModule());

		return expectOf((await import(url.pathToFileURL(path.join(folder, "expect.mjs")).href)).default);
	} finally {
		await fs.rm(folder, { "recursive": true, "force": true });
	}
}

const { expect, expecting } = await madeExpect();
const theirs = () => createRequire(import.meta.url)(createRequire(import.meta.url).resolve("playwright/package.json").replace(/package\.json$/u, "lib/matchers/expect.js"));

const FIXTURE = fs.readFileSync(new URL("fixture.html", import.meta.url));
// The engine as a page script: its types stripped, its exports plain functions, then handed to the page.
// WORKAROUND: tsx keeps a function's name by wrapping it in __name, which a function sent to the page by its text calls.
const ENGINE = "var __name = (target) => target;\n" + stripTypeScriptTypes(fs.readFileSync(new URL("../src/engine.ts", import.meta.url))).replaceAll(/^export /gmu, "") + `\nusePageScript(${JSON.stringify(pageScript())});\nwindow.__engine = { run, resolve };`;

let browser: Browser;
let page: PlaywrightPage;
let ours: InstanceType<typeof Page>;

// The fixture, fresh, every element numbered (data-i) so both sides can name what they found.
async function fresh() {
	await page.setContent(FIXTURE);
	await page.addScriptTag({ "content": ENGINE });
	await page.evaluate(() => {
		for (const [index, element] of [
			...document.querySelectorAll<HTMLElement>("*")
		].entries()) {
			element.dataset["i"] = String(index);
		}
	});
}

before(async () => {
	browser = await launchChromium({});
	page = await browser.newPage();
	ours = new Page({
		"run": async (op) => page.evaluate(async (each) => {
			const outcome = globalThis.__engine.run(document, each);

			return "value" in outcome ? { ...outcome, "value": await outcome.value } : outcome;
		}, op),
		"url": () => page.url()
	});
	await fresh();
});

after(async () => {
	await browser?.close();
});

async function found(locator) {
	return locator.evaluateAll((elements) => elements.map((element) => element.dataset.i));
}

// One Playwright call, made on both sides.
const CASES = {
	"css": (where) => where.locator("button"),
	"css, chained": (where) => where.locator("form").locator("input"),
	"role button": (where) => where.getByRole("button"),
	"role button, name": (where) => where.getByRole("button", { "name": "Save" }),
	"role button, exact name": (where) => where.getByRole("button", { "name": "Save", "exact": true }),
	"role button, name regex": (where) => where.getByRole("button", { "name": /^save/iu }),
	"role button, aria-label": (where) => where.getByRole("button", { "name": "Close dialog" }),
	"role button, labelledby": (where) => where.getByRole("button", { "name": "Labelled by two" }),
	"role button, input value": (where) => where.getByRole("button", { "name": "Send" }),
	"role button, default submit": (where) => where.getByRole("button", { "name": "Submit" }),
	"role button, pressed": (where) => where.getByRole("button", { "pressed": true }),
	"role button, expanded false": (where) => where.getByRole("button", { "expanded": false }),
	"role button, disabled": (where) => where.getByRole("button", { "disabled": true }),
	"role button, include hidden": (where) => where.getByRole("button", { "name": /^Hidden/u, "includeHidden": true }),
	"role link": (where) => where.getByRole("link"),
	"role link, name": (where) => where.getByRole("link", { "name": "Cart" }),
	"role heading": (where) => where.getByRole("heading"),
	"role heading, level 2": (where) => where.getByRole("heading", { "level": 2 }),
	"role heading, level 4": (where) => where.getByRole("heading", { "level": 4 }),
	"role textbox": (where) => where.getByRole("textbox"),
	"role textbox, label": (where) => where.getByRole("textbox", { "name": "Email address" }),
	"role textbox, placeholder name": (where) => where.getByRole("textbox", { "name": "Only a placeholder" }),
	"role searchbox": (where) => where.getByRole("searchbox"),
	"role checkbox": (where) => where.getByRole("checkbox"),
	"role checkbox, checked": (where) => where.getByRole("checkbox", { "checked": true }),
	"role checkbox, name": (where) => where.getByRole("checkbox", { "name": "Subscribe" }),
	"role radio, name": (where) => where.getByRole("radio", { "name": "Pro" }),
	"role combobox": (where) => where.getByRole("combobox"),
	"role listbox": (where) => where.getByRole("listbox"),
	"role option, selected": (where) => where.getByRole("option", { "selected": true }),
	"role group, legend": (where) => where.getByRole("group", { "name": "Plan" }),
	"role navigation": (where) => where.getByRole("navigation", { "name": "Main" }),
	"role region": (where) => where.getByRole("region"),
	"role form": (where) => where.getByRole("form", { "name": "Sign in" }),
	"role banner, main, contentinfo": (where) => where.getByRole("main"),
	"role list, listitem": (where) => where.getByRole("listitem"),
	"role img": (where) => where.getByRole("img"),
	"role img, name": (where) => where.getByRole("img", { "name": "A red apple" }),
	"role table, caption": (where) => where.getByRole("table", { "name": "Prices" }),
	"role cell": (where) => where.getByRole("cell"),
	"role columnheader": (where) => where.getByRole("columnheader"),
	"role rowheader": (where) => where.getByRole("rowheader"),
	"role dialog": (where) => where.getByRole("dialog", { "name": "Notice" }),
	"role progressbar": (where) => where.getByRole("progressbar", { "name": "Loading" }),
	"text": (where) => where.getByText("Hello"),
	"text, across children": (where) => where.getByText("Hello world"),
	"text, case-insensitive": (where) => where.getByText("case sensitive"),
	"text, exact": (where) => where.getByText("Case Sensitive", { "exact": true }),
	"text, exact miss": (where) => where.getByText("case sensitive", { "exact": true }),
	"text, whitespace": (where) => where.getByText("Spaced out text"),
	"text, regex": (where) => where.getByText(/^Footer/u),
	"text, input value": (where) => where.getByText("Click me"),
	"label": (where) => where.getByLabel("Email address"),
	"label, wrapping": (where) => where.getByLabel("Password"),
	"label, aria-label": (where) => where.getByLabel("Notes"),
	"label, checkbox": (where) => where.getByLabel("Remember me"),
	"placeholder": (where) => where.getByPlaceholder("you@example.com"),
	"alt text": (where) => where.getByAltText("A red apple"),
	"title": (where) => where.getByTitle("Your cart"),
	"test id": (where) => where.getByTestId("product-card"),
	"nth, first, last": (where) => where.getByRole("listitem").nth(1),
	"first": (where) => where.getByRole("listitem").first(),
	"last": (where) => where.getByRole("listitem").last(),
	"filter, hasText": (where) => where.getByTestId("product-card").filter({ "hasText": "Pears" }),
	"filter, hasNotText": (where) => where.getByTestId("product-card").filter({ "hasNotText": "Pears" }),
	"filter, has": (where) => where.getByTestId("product-card").filter({
		"has": where.getByRole("heading", { "name": "Apples" })
	}),
	"filter, visible": (where) => where.getByTestId("product-card").filter({ "visible": true }),
	"chained role in test id": (where) => where.getByTestId("product-card").getByRole("button", { "name": "Add to cart" }),
	"or": (where) => where.getByRole("link").or(where.getByRole("heading", { "level": 2 })),
	"or, further in": (where) => where.getByTestId("product-card").getByRole("button").or(where.locator("form")).first(),
	"locator with hasText": (where) => where.locator("div", { "hasText": "Apples" })
};

// The test of one case: what Playwright finds, we find.
function agrees(make) {
	return async () => {
		const theirs = await found(make(page));
		const mine = await found(make(ours));

		assert.deepEqual(mine, theirs, `ours ${JSON.stringify(mine)}, Playwright's ${JSON.stringify(theirs)}`);
	};
}

for (const [name, make] of Object.entries(CASES)) {
	test(`finds as Playwright does: ${name}`, agrees(make));
}

test("states, as Playwright reads them", async () => {
	for (const [name, make, read] of [
		[
			"visible",
			(where) => where.getByRole("button", { "name": "Save", "exact": true }),
			(locator) => locator.isVisible()
		],
		[
			"hidden by display",
			(where) => where.locator("button", { "hasText": "Hidden by display" }),
			(locator) => locator.isVisible()
		],
		[
			"hidden by visibility",
			(where) => where.locator("button", { "hasText": "Hidden by visibility" }),
			(locator) => locator.isVisible()
		],
		[
			"disabled",
			(where) => where.getByRole("button", { "name": "Disabled save" }),
			(locator) => locator.isDisabled()
		],
		[
			"disabled by fieldset",
			(where) => where.getByLabel("Locked field"),
			(locator) => locator.isDisabled()
		],
		[
			"checked",
			(where) => where.getByLabel("Remember me"),
			(locator) => locator.isChecked()
		],
		[
			"aria-checked",
			(where) => where.getByRole("checkbox", { "name": "Custom check" }),
			(locator) => locator.isChecked()
		],
		[
			"editable",
			(where) => where.getByLabel("Email address"),
			(locator) => locator.isEditable()
		],
		[
			"read-only",
			(where) => where.getByLabel("Read only"),
			(locator) => locator.isEditable()
		],
		[
			"text content",
			(where) => where.getByRole("button", { "name": "Labelled by two" }),
			(locator) => locator.textContent()
		],
		[
			"input value",
			(where) => where.getByLabel("Read only"),
			(locator) => locator.inputValue()
		],
		[
			"count",
			(where) => where.getByTestId("product-card"),
			(locator) => locator.count()
		]
	] as [string, (where: PlaywrightPage) => PlaywrightLocator, (locator: PlaywrightLocator) => Promise<unknown>][]) {
		// (ours held to Playwright's own API, which it answers as Playwright's page does)
		assert.deepEqual(await read(make(ours as unknown as PlaywrightPage)), await read(make(page)), name);
	}
});

test("ariaSnapshot: what a page says, written as Playwright writes it", async () => {
	try {
		assert.equal(await ours.locator("body").ariaSnapshot(), await page.locator("body").ariaSnapshot());
		assert.equal(await ours.getByRole("table").ariaSnapshot(), await page.getByRole("table").ariaSnapshot());

		await page.setContent(fs.readFileSync(new URL("said.html", import.meta.url)));
		await page.addScriptTag({ "content": ENGINE });

		const said = await ours.locator("body").ariaSnapshot();

		assert.equal(said, await page.locator("body").ariaSnapshot());
		// (its last script ran, so the shadow root was read)
		assert.match(said, /- heading "Own" \[level=2\]\n- text: i$/u);
	} finally {
		await fresh();
	}
});

test("evaluate: a function of the element, run on the page", async () => {
	const read = async (where) => where.getByRole("link", { "name": "Cart" }).evaluate((element, more) => element.getAttribute("href") + more, "!");

	assert.equal(await read(ours), "/cart!");
	assert.equal(await read(ours), await read(page));

	// (of all of them: none too, without waiting for one)
	for (const selector of ["a", "nothing"]) {
		const all = async (where) => where.locator(selector).evaluateAll((elements, more) => [elements.length, ...elements.map((element) => element.getAttribute("href") + more)], "?");

		assert.deepEqual(await all(ours), await all(page));
	}

	await assert.rejects(ours.getByRole("link").first().evaluate(() => {
		throw new Error("Unable to read it.");
	}), /Unable to read it\./u);
});

test("actions: fill, check, select, click, press Enter submits", async () => {
	await fresh();
	await page.evaluate(() => {
		globalThis.submitted = 0;
		document.getElementById("signin").addEventListener("submit", (event) => {
			event.preventDefault();
			globalThis.submitted += 1;
		});
		globalThis.inputs = 0;
		document.getElementById("email").addEventListener("input", () => {
			globalThis.inputs += 1;
		});
	});

	await ours.getByLabel("Email address").fill("ada@example.com");
	assert.equal(await page.getByLabel("Email address").inputValue(), "ada@example.com");
	assert.ok(await page.evaluate(() => globalThis.inputs) >= 1, "input fired");

	await ours.getByLabel("Subscribe").check();
	assert.equal(await page.getByLabel("Subscribe").isChecked(), true);
	await ours.getByLabel("Remember me").uncheck();
	assert.equal(await page.getByLabel("Remember me").isChecked(), false);

	assert.deepEqual(await ours.getByLabel("Size").selectOption("Large"), ["Large"]);
	assert.equal(await page.getByLabel("Size").inputValue(), "Large");

	await ours.getByRole("radio", { "name": "Pro" }).check();
	assert.equal(await page.getByRole("radio", { "name": "Pro" }).isChecked(), true);

	await ours.getByLabel("Email address").press("Enter");
	assert.equal(await page.evaluate(() => globalThis.submitted), 1, "Enter in a field submits its form");

	await ours.getByPlaceholder("Only a placeholder").pressSequentially("abc");
	assert.equal(await page.getByPlaceholder("Only a placeholder").inputValue(), "abc");
	await ours.getByPlaceholder("Only a placeholder").press("Backspace");
	assert.equal(await page.getByPlaceholder("Only a placeholder").inputValue(), "ab");
});

test("waiting: an action waits for its element; strictness and covering are said", async () => {
	await fresh();
	ours.setDefaultTimeout(2000);

	// Appears later: the click waits for it.
	await page.evaluate(() => {
		setTimeout(() => {
			const button = document.querySelector<HTMLTemplateElement>("#late").content.firstElementChild.cloneNode(true);

			button.addEventListener("click", () => {
				button.textContent = "Clicked";
			});
			document.body.append(button);
		}, 300);
	});
	await ours.getByRole("button", { "name": "Late button" }).click();
	await expect(ours.getByRole("button", { "name": "Clicked" })).toBeVisible();

	await assert.rejects(ours.getByRole("button", { "name": "Add to cart" }).click(), /strict mode violation: .* resolved to 2 elements/u);
	await assert.rejects(ours.getByRole("button", { "name": "Under the cover" }).click({ "timeout": 300 }), (error) => error instanceof TimeoutError && error.message.includes("is on top of"));
	await assert.rejects(ours.getByRole("button", { "name": "Nothing like it" }).click({ "timeout": 300 }), /no element matches/u);
});

test("expect: waits until it holds, and .not", async () => {
	await fresh();
	await page.evaluate(() => {
		setTimeout(() => {
			document.querySelector("h1").textContent = "Shop (3)";
		}, 300);
	});

	await expect(ours.getByRole("heading", { "level": 1 })).toHaveText("Shop (3)");
	await expect(ours.getByRole("heading", { "level": 1 })).toContainText("(3)");
	await expect(ours.getByRole("listitem")).toHaveCount(3);
	await expect(ours.getByRole("listitem")).toHaveText(["One", "Two", "Three"]);
	await expect(ours.getByLabel("Read only")).toHaveValue("fixed");
	await expect(ours.getByRole("link", { "name": "Cart" })).toHaveAttribute("href", "/cart");
	await expect(ours.getByLabel("Remember me")).toBeChecked();
	await expect(ours.getByRole("button", { "name": "Disabled save" })).toBeDisabled();
	await expect(ours.locator("button", { "hasText": "Hidden by display" })).toBeHidden();
	await expect(ours.getByText("Nothing like it")).not.toBeVisible();
});

// Assertions, each made of Playwright's page with Playwright's `expect` and of ours with ours: that hold, and that don't.
const BRIEFLY = { "timeout": 500 };
const AT_ONCE = 30;
const ASSERTIONS = [
	(it, on) => it(on.locator("h1")).toHaveText("Shop", BRIEFLY),
	(it, on) => it(on.locator("h1")).toHaveText("Wrong", BRIEFLY),
	(it, on) => it(on.locator("h1")).toHaveText("SHOP", { ...BRIEFLY, "ignoreCase": true }),
	(it, on) => it(on.locator("h1")).not.toHaveText(/^Sh/u, BRIEFLY),
	(it, on) => it(on.locator("h1")).toContainText("it's", BRIEFLY),
	(it, on) => it(on.locator("li")).toHaveText(["One", /tw/iu, "Three"], BRIEFLY),
	(it, on) => it(on.locator("li")).toHaveText(["One", "Three"], BRIEFLY),
	(it, on) => it(on.locator("li")).toContainText(["One", "Three"], BRIEFLY),
	(it, on) => it(on.locator("li")).toHaveText("One", BRIEFLY),
	(it, on) => it(on.locator("li")).toHaveCount(5, BRIEFLY),
	(it, on) => it(on.locator("li")).toHaveCount(3, BRIEFLY),
	(it, on) => it(on.locator("nothing")).toHaveCount(0, BRIEFLY),
	(it, on) => it(on.locator("nothing")).toHaveText("x", BRIEFLY),
	(it, on) => it(on.locator("nothing")).not.toHaveText("x", BRIEFLY),
	...["toBeVisible", "toBeHidden", "toBeAttached", "toBeEnabled", "toBeDisabled", "toBeEditable", "toBeEmpty", "toBeFocused", "toBeInViewport"].flatMap((name) => ["#field", "#off", "#gone", "#below", "nothing"].flatMap((selector) => [
		(it, on) => it(on.locator(selector))[name](BRIEFLY),
		(it, on) => it(on.locator(selector)).not[name](BRIEFLY)
	])),
	(it, on) => it(on.getByRole("checkbox", { "name": "Agreed" })).toBeChecked(BRIEFLY),
	(it, on) => it(on.getByRole("checkbox", { "name": "Agreed" })).toBeChecked({ ...BRIEFLY, "checked": false }),
	(it, on) => it(on.locator("h1")).toBeChecked(BRIEFLY),
	(it, on) => it(on.locator("#field")).toHaveValue("typed", BRIEFLY),
	(it, on) => it(on.locator("#field")).toHaveValue(/^other/u, BRIEFLY),
	(it, on) => it(on.locator("#many")).toHaveValues(["a", /c/u], BRIEFLY),
	(it, on) => it(on.locator("#many")).toHaveValues(["a"], BRIEFLY),
	(it, on) => it(on.locator("#field")).toHaveValues(["a"], BRIEFLY),
	(it, on) => it(on.locator("#field")).toHaveAttribute("title", BRIEFLY),
	(it, on) => it(on.locator("#field")).toHaveAttribute("title", "Hint", BRIEFLY),
	(it, on) => it(on.locator("#field")).toHaveAttribute("title", "Other", BRIEFLY),
	(it, on) => it(on.locator("#field")).not.toHaveAttribute("nothing", BRIEFLY),
	(it, on) => it(on.locator("#field")).toHaveClass("one two", BRIEFLY),
	(it, on) => it(on.locator("#field")).toHaveClass("one", BRIEFLY),
	(it, on) => it(on.locator("#field")).toContainClass("two", BRIEFLY),
	(it, on) => it(on.locator("#field")).toContainClass("three", BRIEFLY),
	(it, on) => it(on.locator("#field")).toHaveCSS("color", "rgb(1, 2, 3)", BRIEFLY),
	(it, on) => it(on.locator("#field")).toHaveCSS("color", "red", BRIEFLY),
	(it, on) => it(on.locator("#field")).toHaveId("field", BRIEFLY),
	(it, on) => it(on.locator("#field")).toHaveJSProperty("value", "typed", BRIEFLY),
	(it, on) => it(on.locator("#field")).toHaveJSProperty("value", { "a": 1 }, BRIEFLY),
	(it, on) => it(on.locator("#field")).toHaveRole("textbox", BRIEFLY),
	(it, on) => it(on.locator("#field")).toHaveRole("button", BRIEFLY),
	(it, on) => it(on.locator("#field")).toHaveAccessibleName("Name", BRIEFLY),
	(it, on) => it(on.locator("#field")).toHaveAccessibleDescription("Other", BRIEFLY),
	(it, on) => it(on.locator("ul")).toMatchAriaSnapshot("- list:\n  - listitem: One\n  - listitem: /T.o/", BRIEFLY),
	(it, on) => it(on.locator("ul")).toMatchAriaSnapshot("\n\t- list:\n\t  - listitem: Four\n", BRIEFLY),
	(it, on) => it(on.locator("ul")).not.toMatchAriaSnapshot("- list", BRIEFLY),
	(it, on) => it(on.locator("ul")).toMatchAriaSnapshot("- list:\n  - /children: equal\n  - listitem: One", BRIEFLY),
	(it, on) => it(on.locator("ul")).toMatchAriaSnapshot("- list [level=x]", BRIEFLY),
	(it, on) => it(on.locator("nothing")).toMatchAriaSnapshot("- list", BRIEFLY),
	(it, on) => it(on).toMatchAriaSnapshot("- heading \"Shop, it's open\" [level=1]\n- checkbox \"Agreed\" [checked]", BRIEFLY),
	(it, on) => it(on).toMatchAriaSnapshot("- heading \"Another\"", BRIEFLY),
	(it, on) => it(on).toHaveTitle("A shop", BRIEFLY),
	(it, on) => it(on).toHaveTitle(/^B/u, BRIEFLY),
	(it, on) => it(on).toHaveURL("about:blank", BRIEFLY),
	(it, on) => it(on).toHaveURL((address) => address.protocol === "about:", BRIEFLY),
	(it, on) => it(on).not.toHaveURL((address) => address.protocol === "about:", BRIEFLY),
	(it, on) => it.soft(on.locator("h1")).toHaveText("Shop, it's open", BRIEFLY),
	(it, on) => it(on.locator("h1"), "the shop's name").toHaveText("Wrong", BRIEFLY),
	(it, on) => it.configure(BRIEFLY)(on.locator("h1")).toHaveText("Wrong"),
	(it) => it({ "a": [1, { "b": 2 }] }).toEqual({ "a": [1, { "b": 2 }], "c": undefined }),
	(it) => it({ "a": [1, { "b": 2 }] }).toEqual({ "a": [1, { "b": 3 }] }),
	(it) => it({ "a": 1, "b": undefined }).toStrictEqual({ "a": 1 }),
	(it) => it({ "a": 1, "b": 2 }).toMatchObject({ "a": it.any(Number), "b": it.closeTo(2.001) }),
	(it) => it([1, 2]).toEqual(it.arrayContaining([3])),
	(it) => it("a needle").toMatch(/thread/u),
	(it) => it([1, 2, 3]).toContain(4),
	(it) => it([{ "a": 1 }]).toContainEqual({ "a": 1 }),
	(it) => it(0.1 + 0.2).toBeCloseTo(0.3),
	(it) => it({ "a": { "b": 1 } }).toHaveProperty("a.b", 2),
	(it) => it(new Map()).toBeInstanceOf(Set),
	(it) => it(() => { throw new TypeError("no such thing"); }).toThrow(/such/u),
	(it) => it(() => undefined).toThrow("anything"),
	(it) => it(Promise.resolve(3)).resolves.toBe(4),
	(it) => it(Promise.reject(new Error("refused"))).rejects.toThrow("refused"),
	(it) => it.poll(() => 3, BRIEFLY).toBe(4),
	(it) => it(() => { throw new Error("not yet"); }).toPass(BRIEFLY),
	(it) => it.extend({ "toBeEven": (value) => ({ "pass": value % 2 === 0, "message": () => `${String(value)} is odd` }) })(3).toBeEven()
];

// What an assertion comes to: nothing, or what it says (how often it asked, and when, aside).
async function said(assertion: () => unknown) {
	try {
		await assertion();

		return "holds";
	} catch (error) {
		return String((error as Error).message).replaceAll(/^ {4}(?:\d+ ×|-) /gmu, "    ").replaceAll(/\n\s+at .*/gu, "");
	}
}

test("expect: each of Playwright's assertions holds or fails as its own does, and says the same", async (context) => {
	if (browser.newBrowserCDPSession === undefined) {
		context.skip("In the editor, Playwright's own isn't there to compare with: it starts a browser's process.");

		return;
	}

	await page.setContent(`<!doctype html><title>A shop</title><h1>Shop, it's open</h1><ul><li>One</li><li>Two</li><li>Three</li></ul>
<label>Name <input id=field class="one two" title=Hint value=typed style="color:rgb(1,2,3)"></label><input id=off disabled><p id=gone hidden></p>
<label><input type=checkbox checked>Agreed</label><select id=many multiple><option selected>a<option>b<option selected>c</select><div style="height:5000px"></div><p id=below>Below</p>`);
	await page.addScriptTag({ "content": ENGINE });

	// (each in a test, without which a snapshot isn't matched)
	const { "expect": theirExpect, "setExpectConfig": giveTheirs } = theirs();

	expecting({});
	giveTheirs({ "updateSnapshots": "none", "filteredStackTrace": (frames) => frames, "testInfo": { "_addStep": () => ({ "complete": () => undefined }), "_deadline": () => ({ "deadline": Infinity, "timeout": 0 }) } });

	const outcomes = [];
	const bothSay = async (assertion) => Promise.all([said(() => assertion(theirExpect, page)), said(() => assertion(expect, ours))]);

	// (some at once, for time, and not all, for each to be asked more than once in its own)
	for (let from = 0; from < ASSERTIONS.length; from += AT_ONCE) {
		outcomes.push(...await Promise.all(ASSERTIONS.slice(from, from + AT_ONCE).map(bothSay)));
	}

	for (const [at, [theirs, mine]] of outcomes.entries()) {
		assert.equal(mine, theirs, String(ASSERTIONS[at]));
	}

	assert.ok(outcomes.filter(([theirs]) => theirs === "holds").length > 20 && outcomes.filter(([theirs]) => theirs !== "holds").length > 20);
});

test("expect: what a test gives it: a time, how long the test has left, and where a soft failure goes", async () => {
	const soft: string[] = [];
	const began = performance.now();

	expecting({ "timeout": 100, "time": () => ({ "left": 600, "timeout": 1000 }), "soft": ({ message }) => soft.push(message) });

	try {
		await assert.rejects(expect(ours.locator("nothing")).toBeVisible(), /Timeout: 100ms/u);
		await expect.soft(ours.locator("nothing")).toBeVisible();
		assert.equal(soft.length, 1);
		await assert.rejects(expect(() => { throw new Error("not yet"); }).toPass(), /not yet[^]*Test timeout of 1000ms exceeded/u);
		assert.ok(performance.now() - began < 2000);
	} finally {
		expecting({});
	}
});

test("into open shadow roots, as Playwright goes: selectors crossing them, roles, names, text and actions", async () => {
	await page.setContent(`<!doctype html><section id=top><x-button id=plain title="Reset it">Save</x-button><x-button id=hidden aria-hidden=true>Gone</x-button><x-panel></x-panel><button id=light>Light</button></section>`);
	await page.evaluate(() => {
		const define = (name, html) => {
			customElements.define(name, class extends HTMLElement {
				constructor() {
					super();
					this.attachShadow({ "mode": "open" }).innerHTML = html;
				}
			});
		};

		globalThis.clicked = [];
		define("x-button", "<button part=base><slot></slot></button>");
		define("x-panel", "<h2 class=title>A panel</h2><div class=body><x-button id=nested>Inner</x-button><input aria-label=Named placeholder=Hint value=typed></div><label>Plain<input id=labelled></label>");
		document.addEventListener("click", (event) => {
			globalThis.clicked.push((event.composedPath()[0] as Element).tagName);
		}, true);
	});
	await page.addScriptTag({ "content": ENGINE });

	const same = async (call, expected, read = (locator) => locator.count()) => {
		const [theirs, mine] = [await read(call(page)), await read(call(ours))];

		assert.deepEqual(theirs, expected, `Playwright's own: ${String(call)}`);
		assert.deepEqual(mine, theirs, String(call));
	};

	const texts = (locator) => locator.allTextContents();

	// Selectors: inside one, across one by descendant and by child, from a host, and through two.
	await same((where) => where.locator("button"), 4);
	await same((where) => where.locator("h2.title"), 1);
	await same((where) => where.locator("x-button button"), 3);
	await same((where) => where.locator("#plain > button"), 1);
	await same((where) => where.locator("x-panel .body button"), 1);
	await same((where) => where.locator("section x-panel #nested button"), 1);
	await same((where) => where.locator("h2 + .body"), 1);
	await same((where) => where.locator("h2 ~ label"), 1);
	await same((where) => where.locator("x-panel h2, #light"), 2);
	await same((where) => where.locator("[title='Reset it']"), 1);
	await same((where) => where.locator("#plain").locator("button"), 1);
	await same((where) => where.locator("x-panel").locator("input"), 2);

	// Text, roles and names, as a person's tools would read them.
	await same((where) => where.getByText("A panel"), ["A panel"], texts);
	await same((where) => where.getByText("Inner"), 1);
	await same((where) => where.getByRole("heading"), 1);
	await same((where) => where.getByRole("button", { "name": "Save" }), 1);
	await same((where) => where.getByRole("button", { "name": "Inner" }), 1);
	await same((where) => where.getByRole("button", { "name": "Gone" }), 0);
	await same((where) => where.getByRole("button", { "name": "Gone", "includeHidden": true }), 1);
	await same((where) => where.getByRole("button", { "name": "Reset it" }), 0);
	await same((where) => where.getByTitle("Reset it"), 1);
	await same((where) => where.getByRole("textbox", { "name": "Named" }), 1);
	await same((where) => where.getByLabel("Named"), 1);
	await same((where) => where.getByPlaceholder("Hint"), 1);
	await same((where) => where.locator("#plain"), ["Save"], texts);

	// What toHaveText reads has a shadow root's text, where textContent hasn't.
	await same((where) => where.locator("x-panel"), "", (locator) => locator.textContent());
	await expect(ours.locator("x-panel")).toContainText("A panel");
	await expect(ours.locator("x-panel")).toHaveText(["A panelInnerPlain"]);

	// An action on what's inside one, not covered by its own host: on the same element a real click lands on.
	for (const where of [page, ours]) {
		await where.getByRole("button", { "name": "Inner" }).click();
		await where.locator("#plain").click();
	}

	const landed = await page.evaluate(() => globalThis.clicked);

	assert.deepEqual(landed.slice(2), landed.slice(0, 2));
	await ours.getByRole("textbox", { "name": "Named" }).fill("changed");
	await expect(ours.getByRole("textbox", { "name": "Named" })).toHaveValue("changed");
});

test("typing into an EditContext, as real keys do: the same events, the same text", async () => {
	const set = async () => {
		await page.setContent("<!doctype html><div id=typed tabindex=0 style='width:200px;height:50px'>x</div>");
		await page.addScriptTag({ "content": ENGINE });
		await page.evaluate(() => {
			// (EditContext isn't in TypeScript's DOM types yet)
			type TextUpdate = Event & { "text": string; "updateRangeStart": number; "updateRangeEnd": number; "selectionStart": number; "selectionEnd": number };
			const element = document.querySelector<HTMLElement & { "editContext"?: EventTarget }>("#typed");

			element.editContext = new (globalThis as unknown as { "EditContext": new () => EventTarget }).EditContext();
			globalThis.updates = [];
			element.editContext.addEventListener("textupdate", (event) => {
				const { text, updateRangeStart, updateRangeEnd, selectionStart, selectionEnd } = event as TextUpdate;

				globalThis.updates.push({
					"text": text,
					"updateRangeStart": updateRangeStart,
					"updateRangeEnd": updateRangeEnd,
					"selectionStart": selectionStart,
					"selectionEnd": selectionEnd
				});
			});
			element.focus();
		});
	};

	const seen = () => page.evaluate(() => ({ "updates": globalThis.updates, "text": document.querySelector<HTMLElement & { "editContext"?: { "text": string } }>("#typed").editContext.text }));

	await set();
	await page.locator("#typed").pressSequentially("abc");

	const theirs = await seen();

	assert.equal(theirs.text, "abc", "real keys, through Playwright");

	await set();
	await ours.locator("#typed").pressSequentially("abc");
	assert.deepEqual(await seen(), theirs);
});

test("a line's end typed is Enter pressed, on either side", async () => {
	const typed = async (type: (text: string) => Promise<void>) => {
		await page.setContent("<textarea id=lines></textarea><div id=context tabindex=0>its own text</div>");
		await page.evaluate(() => {
			const element = document.querySelector<HTMLElement & { "editContext"?: unknown }>("#context");

			globalThis.keys = [];
			element.editContext = new (globalThis as unknown as { "EditContext": new () => unknown }).EditContext();
			document.addEventListener("keydown", ({ key, code, keyCode }) => globalThis.keys.push([key, code, keyCode]));
			element.addEventListener("beforeinput", ({ inputType }) => globalThis.keys.push(inputType));
		});
		await type("a\nb");

		return page.evaluate(() => ({ "keys": globalThis.keys, "text": document.querySelector<HTMLTextAreaElement>("#lines").value }));
	};

	const alike = async (selector: string) => {
		const theirs = await typed((text) => page.locator(selector).pressSequentially(text));

		assert.deepEqual(theirs.keys.filter((key: unknown) => Array.isArray(key))[1], ["Enter", "Enter", 13], "real keys, through Playwright");
		assert.deepEqual(await typed((text) => ours.locator(selector).pressSequentially(text)), theirs);
	};

	await alike("#lines");
	await alike("#context");
});

test("a click on a button whose icon is slotted into it, the icon what's under the pointer: not covered, on either side", async () => {
	const clicks = async (click) => {
		await page.setContent("<x-iconed><svg width=40 height=40 style='display:block'><rect width=40 height=40 /></svg></x-iconed>");
		await page.addScriptTag({ "content": ENGINE });
		await page.evaluate(() => {
			if (customElements.get("x-iconed") === undefined) {
				customElements.define("x-iconed", class extends HTMLElement {
					constructor() {
						super();
						this.attachShadow({ "mode": "open" }).innerHTML = "<button style='padding:0;border:0'><slot></slot></button>";
					}
				});
			}

			globalThis.clicked = 0;
			document.querySelector("x-iconed").shadowRoot.querySelector("button").addEventListener("click", () => {
				globalThis.clicked += 1;
			});
		});
		await click();

		return page.evaluate(() => globalThis.clicked);
	};

	assert.equal(await clicks(async () => page.locator("x-iconed button").click({ "timeout": 2000 })), 1);
	assert.equal(await clicks(async () => ours.locator("x-iconed button").click({ "timeout": 2000 })), 1);
	await fresh();
});

test("a click on a button whose label is its host's own text: heard by the button in the shadow root, as Web Awesome's submits its form, on either side", async () => {
	const clicks = async (click) => {
		await page.setContent("<x-labelled>Send</x-labelled>");
		await page.addScriptTag({ "content": ENGINE });
		await page.evaluate(() => {
			if (customElements.get("x-labelled") === undefined) {
				customElements.define("x-labelled", class extends HTMLElement {
					constructor() {
						super();
						this.attachShadow({ "mode": "open" }).innerHTML = "<button><slot name=start></slot><slot></slot></button>";
					}
				});
			}

			globalThis.clicked = 0;
			document.querySelector("x-labelled").shadowRoot.querySelector("button").addEventListener("click", () => {
				globalThis.clicked += 1;
			});
		});
		await click();

		return page.evaluate(() => globalThis.clicked);
	};

	assert.equal(await clicks(async () => page.locator("x-labelled").click({ "timeout": 2000 })), 1);
	assert.equal(await clicks(async () => ours.locator("x-labelled").click({ "timeout": 2000 })), 1);
	await fresh();
});

test("a click on a button the page can't scroll to: it isn't clicked, and the click says why, on either side", async () => {
	const clicked = async (click) => {
		await page.setContent("<button style='position:fixed;top:5000px'>Below</button>");
		await page.addScriptTag({ "content": ENGINE });
		await page.evaluate(() => {
			globalThis.clicked = 0;
			document.querySelector("button").addEventListener("click", () => {
				globalThis.clicked += 1;
			});
		});
		await assert.rejects(click(), /outside of the viewport/u);

		return page.evaluate(() => globalThis.clicked);
	};

	assert.equal(await clicked(async () => page.locator("button").click({ "timeout": 1000 })), 0);
	assert.equal(await clicked(async () => ours.locator("button").click({ "timeout": 1000 })), 0);
	await fresh();
});

test("a click on a checkbox drawn over its input, in a shadow root's label: what's under the pointer clicked, so it's checked, on either side", async () => {
	const checked = async (click) => {
		await page.setContent("<x-check></x-check>");
		await page.addScriptTag({ "content": ENGINE });
		await page.evaluate(() => {
			if (customElements.get("x-check") === undefined) {
				customElements.define("x-check", class extends HTMLElement {
					constructor() {
						super();
						// (the box drawn over the input it toggles: SVG's own layout, the rect painted after the input)
						this.attachShadow({ "mode": "open" }).innerHTML = "<label><svg width=40 height=40><foreignObject width=40 height=40><input type=checkbox></foreignObject><rect width=40 height=40 /></svg></label>";
					}
				});
			}
		});
		await click();

		return page.evaluate(() => document.querySelector("x-check").shadowRoot.querySelector("input").checked);
	};

	assert.equal(await checked(async () => page.locator("x-check").click({ "timeout": 2000 })), true);
	assert.equal(await checked(async () => ours.locator("x-check").click({ "timeout": 2000 })), true);
	await fresh();
});

// Two frames driven as pages, in the page this runs in: what the first is told as focus moves in it, and as the other
// takes it and it comes back.
async function focusMoved() {
	document.body.innerHTML = "<iframe id=a srcdoc='<input id=one><input id=two>'></iframe><iframe id=b srcdoc='<input id=other>'></iframe>";

	const [frameA, frameB] = await Promise.all(["a", "b"].map((id) => new Promise<HTMLIFrameElement>((resolve) => {
		const frame = document.querySelector<HTMLIFrameElement>(`#${id}`);

		frame.addEventListener("load", () => {
			resolve(frame);
		});
	})));
	const settled = () => new Promise((resolve) => {
		setTimeout(resolve, 0);
	});
	const run = (frame, action, id) => globalThis.__engine.run(frame.contentDocument, {
		"action": action,
		"args": [],
		"steps": [
			{ "kind": "css", "selector": `#${id}` }
		]
	});
	const active = () => frameA.contentDocument.activeElement.id;
	const heard = [];

	for (const type of ["focus", "focusin", "blur", "focusout"] as const) {
		for (const id of ["one", "two"]) {
			frameA.contentDocument.getElementById(id).addEventListener(type, ({ relatedTarget }) => {
				heard.push([
					type,
					id,
					...relatedTarget === null
						? []
						: [(relatedTarget as Element).id]
				].join(" "));
			});
		}
	}

	run(frameA, "focus", "one");
	run(frameA, "focus", "two");
	await settled();

	const within = heard.splice(0);

	run(frameB, "focus", "other");
	await settled();

	const whileAway = heard.splice(0);
	const stayed = active();

	run(frameA, "focus", "one");
	await settled();

	const back = heard.splice(0).sort((one, other) => one.localeCompare(other));

	run(frameA, "blur", "one");
	await settled();

	return {
		"within": within,
		"whileAway": whileAway,
		"stayed": stayed,
		"back": back,
		"blurred": heard,
		"left": active(),
		"hasFocus": frameA.contentDocument.hasFocus()
	};
}

const FOCUS_MOVED = {
	"within": [
		"focus one",
		"focusin one",
		"blur one two",
		"focusout one two",
		"focus two one",
		"focusin two one"
	],
	// (another frame taking focus isn't focus leaving, to this one: what it had focused, it still has)
	"whileAway": [],
	"stayed": "two",
	"blurred": ["blur one", "focusout one"],
	"left": "",
	"hasFocus": true
};

// (what it's told on coming back, in any order: what took the focus is told first where the browser sends it)
function backTold({ back, ...told }) {
	assert.deepEqual(told, FOCUS_MOVED);
	assert.deepEqual(back.map((each) => each.split(" ").slice(0, 2).join(" ")), [
		"blur two",
		"focus one",
		"focusin one",
		"focusout two"
	]);
}

test("a frame driven as a page keeps its focus when another takes it, and is told focus moving within it", async () => {
	await page.setContent("");
	await page.addScriptTag({ "content": ENGINE });
	backTold(await page.evaluate(focusMoved));
	await fresh();
});

test("in a window nobody is in, as a background tab's, the same", async (context) => {
	if (browser.newBrowserCDPSession === undefined) {
		context.skip("In the editor, the test before this one is in such a window whenever the tab is.");

		return;
	}

	// (a page Playwright opens is always focused, so this one is opened past it. It's given the focus a moment after it
	// opens, and loses it minimized)
	const cdp = await browser.newBrowserCDPSession();
	const { browserContextId } = await cdp.send("Target.createBrowserContext");
	const { targetId } = await cdp.send("Target.createTarget", { "url": "about:blank", "browserContextId": browserContextId });
	const { sessionId } = await cdp.send("Target.attachToTarget", { "targetId": targetId, "flatten": false });
	const evaluate = async (expression) => {
		const answer = new Promise<{ "result": { "result": { "value": unknown }; "exceptionDetails"?: unknown } }>((resolve) => {
			cdp.once("Target.receivedMessageFromTarget", ({ message }) => {
				resolve(JSON.parse(message));
			});
		});

		await cdp.send("Target.sendMessageToTarget", {
			"sessionId": sessionId,
			"message": JSON.stringify({
				"id": 1,
				"method": "Runtime.evaluate",
				"params": { "expression": expression, "awaitPromise": true, "returnByValue": true }
			})
		});

		const { "result": { result, exceptionDetails } } = await answer;

		assert.equal(exceptionDetails, undefined);

		return result.value;
	};

	const focused = async (wanted) => evaluate(`new Promise(function poll(resolve) {
		document.hasFocus() === ${String(wanted)} ? resolve() : setTimeout(poll, 20, resolve);
	})`);

	await focused(true);

	const { windowId } = await cdp.send("Browser.getWindowForTarget", { "targetId": targetId });

	await cdp.send("Browser.setWindowBounds", {
		"windowId": windowId,
		"bounds": { "windowState": "minimized" }
	});
	await focused(false);
	await evaluate(ENGINE);
	backTold(await evaluate(`(${String(focusMoved)})()`) as Awaited<ReturnType<typeof focusMoved>>);
	assert.equal(await evaluate("document.hasFocus()"), false);
	await cdp.send("Target.disposeBrowserContext", { "browserContextId": browserContextId });
});

test("keys, as real ones send them: each key's code and legacy keyCode, punctuation's not its character's", async () => {
	const seenBy = async (press) => {
		await fresh();
		await page.evaluate(() => {
			globalThis.seen = [];
			document.addEventListener("keydown", ({ key, code, keyCode, which }) => {
				globalThis.seen.push({
					"key": key,
					"code": code,
					"keyCode": keyCode,
					"which": which
				});
			}, true);
		});
		await press();

		return page.evaluate(() => globalThis.seen);
	};

	const keys = [
		"a",
		"A",
		"1",
		"!",
		".",
		">",
		"\"",
		"'",
		":",
		"{",
		"/",
		" ",
		"Home",
		"End",
		"PageDown",
		"Enter",
		"Delete",
		"F1"
	];
	const theirs = await seenBy(async () => {
		for (const key of keys) {
			await page.getByLabel("Email address").press(key);
		}
	});
	const mine = await seenBy(async () => {
		for (const key of keys) {
			await ours.getByLabel("Email address").press(key);
		}
	});

	assert.equal(theirs.length, keys.length);
	assert.deepEqual(mine, theirs);
});

test("a mouse moved, put down and let go: what's under it is told what a real one tells it, on either side", async () => {
	const seenBy = async (mouse) => {
		await page.setContent("<!doctype html><svg width=300 height=120><g><rect id=left width=100 height=100 /><rect id=in tabindex=0 width=40 height=40 /></g><rect id=right x=100 width=100 height=100 /></svg>");
		await page.addScriptTag({ "content": ENGINE });
		await page.evaluate(() => {
			globalThis.seen = [];

			// (Chromium says a pointer is over and enters before each thing it does, where the mouse's says so once)
			for (const type of ["pointermove", "pointerdown", "pointerup", "mouseover", "mouseenter", "mousemove", "mousedown", "mouseup", "mouseout", "mouseleave", "click"]) {
				document.addEventListener(type, (event) => {
					const { type, target, clientX, clientY, button, buttons, detail } = event as MouseEvent;

					// (where Playwright's mouse waits while ours moves)
					if (clientX !== 400) {
						globalThis.seen.push([type, (target as Element).id, clientX, clientY, button, buttons, detail].join(" "));
					}
				}, true);
			}
		});
		await mouse.move(60, 60);
		await page.evaluate(() => {
			globalThis.seen = [];
		});
		await mouse.move(20, 20);
		await mouse.down();
		await mouse.up();
		await mouse.move(60, 60);
		await mouse.down();
		await mouse.move(150, 60, { "steps": 3 });
		await mouse.up();

		return page.evaluate(() => [...globalThis.seen, `focus ${document.activeElement.id}`]);
	};

	const theirs = await seenBy(page.mouse);

	// (Playwright's mouse stays where it was from one document to the next)
	await page.mouse.move(400, 400);

	const mine = await seenBy(ours.mouse);

	assert.ok(theirs.includes("click in 20 20 0 0 1"));
	assert.deepEqual(mine, theirs);
	await fresh();
});

// What each side's `act` makes the page hear, on a page with `html` and any frame's in it, frames' as `frame:`.
async function heardBy(html: string, types: string[], act: (at: typeof page | typeof ours) => Promise<void>, at: typeof page | typeof ours): Promise<string[]> {
	await page.setContent(html);
	await page.addScriptTag({ "content": ENGINE });
	await page.waitForFunction(() => Array.from(document.querySelectorAll("iframe")).every((frame) => frame.contentDocument?.readyState === "complete" && frame.contentDocument.body.childElementCount > 0));
	// (from the same place, whichever side it is)
	await page.mouse.move(600, 500);
	await ours.mouse.move(600, 500);
	await page.evaluate((kinds) => {
		globalThis.seen = [];

		for (const [where, each] of [["", document], ...Array.from(document.querySelectorAll("iframe")).map((frame) => ["frame:", frame.contentDocument] as const)] as const) {
			for (const kind of kinds) {
				each.addEventListener(kind, (event) => {
					const { type, target, clientX, clientY, button, buttons, detail, deltaY, key, code, shiftKey, ctrlKey } = event as MouseEvent & WheelEvent & KeyboardEvent;

					globalThis.seen.push(`${where}${[type, (target as Element).id, clientX, clientY, button, buttons, detail, deltaY, key, code, shiftKey, ctrlKey].filter((value) => value !== undefined).join(" ")}`);
				}, true);
			}
		}
	}, types);
	await act(at);

	return page.evaluate(() => globalThis.seen);
}

test("what captures the mouse as it goes down hears it wherever it goes, until it's let go", async () => {
	const act = async ({ mouse }) => {
		await mouse.move(20, 20);
		await mouse.down();
		await mouse.move(150, 60, { "steps": 2 });
		await mouse.up();
		await mouse.move(160, 70);
	};
	const html = "<!doctype html><svg width=300 height=120><g id=holds><rect id=grip width=100 height=100 /></g><rect id=other x=100 width=100 height=100 /></svg><script>document.getElementById('holds').addEventListener('pointerdown', ({ currentTarget, pointerId }) => { currentTarget.setPointerCapture(pointerId); globalThis.has = currentTarget.hasPointerCapture(pointerId); });</script>";
	const kinds = ["gotpointercapture", "lostpointercapture", ...MOUSE];

	// (Chromium gives its own mouse once to a page written over in place, and no more)
	await page.goto("about:blank");

	const theirs = await heardBy(html, kinds, act, page);

	assert.ok(theirs.some((said) => said.startsWith("pointermove holds")));
	assert.deepEqual(await heardBy(html, kinds, act, ours), theirs);
	assert.equal(await page.evaluate(() => globalThis["has"]), true);
	await fresh();
});

const MOUSE = ["pointermove", "pointerdown", "pointerup", "mouseover", "mouseenter", "mousemove", "mousedown", "mouseup", "mouseout", "mouseleave", "click", "dblclick", "auxclick", "contextmenu", "wheel"];

// Whether `act` makes a page hear the same from Playwright's Page as from ours; what it heard.
async function soundsAlike(html: string, types: string[], act: (at: typeof page | typeof ours) => Promise<void>): Promise<string[]> {
	const theirs = await heardBy(html, types, act, page);

	assert.deepEqual(await heardBy(html, types, act, ours), theirs);
	await fresh();

	return theirs;
}

test("a mouse's clicks, of each button and twice: heard as a real one's are, on either side", async () => {
	const heard = await soundsAlike("<!doctype html><button id=one style='width:100px;height:100px'>One</button>", MOUSE, async ({ mouse }) => {
		await mouse.click(20, 20);
		await mouse.click(30, 20, { "button": "right" });
		await mouse.click(40, 20, { "button": "middle" });
		await mouse.dblclick(50, 20);
	});

	assert.ok(heard.some((each) => each.startsWith("contextmenu one")));
	assert.ok(heard.some((each) => each.startsWith("dblclick one")));
});

test("a wheel turned: what's under it hears, and the nearest thing that can scrolls, on either side", async () => {
	const tops = [];

	await soundsAlike(`<!doctype html><textarea id=box rows=5>${"line\n".repeat(50)}</textarea>`, ["wheel"], async ({ mouse }) => {
		await mouse.move(50, 50);
		await mouse.wheel(0, 100);
		await page.waitForFunction(() => document.querySelector("#box").scrollTop === 100);
		tops.push(await page.evaluate(() => document.querySelector("#box").scrollTop));
	});

	assert.deepEqual(tops, [100, 100]);
});

test("a mouse over a frame and out again: what's in the frame hears it where it is there, on either side", async () => {
	const heard = await soundsAlike("<!doctype html><p id=out style='height:50px'>Out</p><iframe id=in width=200 height=100 style='border:3px solid;padding:4px' srcdoc='<button id=deep><svg width=80 height=60></svg></button>'></iframe>", MOUSE, async ({ mouse }) => {
		await mouse.move(20, 20);
		await mouse.click(50, 120);
		await mouse.move(20, 20);
	});

	assert.ok(heard.some((each) => each.startsWith("frame:click ")), heard.join("\n"));
});

test("a keyboard's keys, on what has the focus: heard as a real one's are, and doing what they do, on either side", async () => {
	const values = [];
	const heard = await soundsAlike("<!doctype html><input id=field value=ab><button id=press>Press</button>", ["keydown", "keyup", "input", "click"], async ({ keyboard }) => {
		await page.evaluate(() => {
			const field = document.querySelector<HTMLInputElement>("#field");

			field.focus();
			field.setSelectionRange(2, 2);
		});
		await keyboard.type("cd");
		await keyboard.press("Shift+E");
		await keyboard.press("Control+a");
		await keyboard.insertText("all of it");
		values.push(await page.evaluate(() => document.querySelector<HTMLInputElement>("#field").value));
		await page.evaluate(() => {
			document.querySelector<HTMLElement>("#press").focus();
		});
		await keyboard.press("Space");
	});

	assert.deepEqual(values, ["all of it", "all of it"]);
	assert.ok(heard.some((each) => each.startsWith("click press")));
});

test("keys that move, take out and choose do as a real keyboard's do, on either side", async () => {
	const HTML = "<!doctype html><form id=form><input id=field value='one two three'><input id=other><button id=send>Send</button></form><textarea id=lines rows=4 cols=20>one line\ntwo lines\nthree lines</textarea><div id=rich contenteditable=true>hello there</div><select id=pick><option>a<option disabled>b<option>c</select><input id=no type=radio name=yes><input id=yes type=radio name=yes checked><input id=much type=range value=50><input id=count type=number value=5><input id=fixed readonly value=kept>";
	const states = [];
	const at = async () => page.evaluate(() => {
		const element = document.activeElement as HTMLInputElement;
		const { anchorOffset, focusOffset } = getSelection();

		return [element.id, element.value ?? element.textContent, element.type === "text" || element.type === "textarea" ? [element.selectionStart, element.selectionEnd] : element.isContentEditable ? [anchorOffset, focusOffset] : "", document.querySelector<HTMLInputElement>("#no").checked].join(" ");
	});
	const KEYS = {
		"field": ["Home", "ArrowRight", "Delete", "Control+z", "Delete", "Shift+ArrowRight", "x", "Control+ArrowRight", "Control+Shift+ArrowLeft", "Backspace", "End", "Control+Backspace", "Shift+Home", "Shift+KeyA", "Enter"],
		"lines": ["ArrowUp", "Home", "Shift+End", "Delete", "ArrowDown", "End", "Enter", "a", "Control+Home", "Control+Delete", "Control+a", "Backspace"],
		"rich": ["End", "Backspace", "Shift+ArrowLeft", "Delete", "!", "Control+a", "z"],
		"pick": ["ArrowDown", "ArrowDown", "ArrowUp", "End", "Home"],
		"yes": ["ArrowUp", "ArrowDown", "ArrowDown"],
		"much": ["ArrowRight", "ArrowDown", "ArrowDown"],
		"count": ["ArrowUp", "ArrowUp", "ArrowDown"],
		"fixed": ["Home", "ArrowRight", "x", "Delete"]
	};

	const heard = await soundsAlike(HTML, ["keydown", "keypress", "keyup", "beforeinput", "input", "click"], async ({ keyboard }) => {
		const seen = [];

		await page.evaluate(() => {
			document.querySelector("#form").addEventListener("submit", (event) => { event.preventDefault(); });
		});

		for (const [id, keys] of Object.entries(KEYS)) {
			await page.evaluate((name) => {
				const element = document.querySelector<HTMLInputElement>(`#${name}`);

				element.focus();

				if (element.isContentEditable) {
					getSelection().setPosition(element.firstChild, 0);
				} else if (element.type === "text" || element.type === "textarea") {
					element.setSelectionRange(element.value.length, element.value.length);
				}
			}, id);

			for (const key of keys) {
				await keyboard.press(key);
				seen.push(`${key}: ${await at()}`);
			}
		}

		states.push(seen);
	});

	assert.deepEqual(states[1], states[0]);
	assert.ok(heard.some((each) => each.startsWith("click send")));
});

test("Tab goes where a real one goes, there and back: tabindex, radios, shadow roots, slots and frames", async () => {
	const HTML = "<!doctype html><a href=# id=link>l</a><button id=one>1</button><div><button id=first tabindex=1>0</button></div><input type=radio name=r id=r1><input type=radio name=r id=r2 checked><button disabled id=no>x</button><div inert><button id=inert>i</button></div><div id=host><button id=slotted>s</button></div><iframe id=frame srcdoc='<button id=framed>q</button><input id=typed value=abc>'></iframe><details><summary id=summary>s</summary><button id=folded>h</button></details><textarea id=text>t</textarea><div tabindex=-1 id=never>n</div><button id=last>z</button>";
	const went = [];

	await soundsAlike(HTML, ["focusin"], async ({ keyboard }) => {
		const places = [];
		const place = async () => page.evaluate(() => {
			const within = (element: Element): string => {
				const inside = element.shadowRoot?.activeElement ?? (element as HTMLIFrameElement).contentDocument?.activeElement;

				return inside === null || inside === undefined ? element.id || element.tagName : `${element.id}>${within(inside)}`;
			};

			return within(document.activeElement);
		});

		await page.evaluate(() => {
			document.querySelector("#host").attachShadow({ "mode": "open" }).append(...[["button", "shadowed"], ["slot", ""], ["button", "after"]].map(([tag, id]) => Object.assign(document.createElement(tag), { "id": id })));
			document.querySelector<HTMLElement>("#first").focus();
		});

		// (to the last and back to the first: where it goes past them is the browser's to say, not the page's, and Edge and
		// Playwright's own Chromium differ)
		for (const key of [...Array.from({ "length": 11 }, () => "Tab"), ...Array.from({ "length": 11 }, () => "Shift+Tab")]) {
			await keyboard.press(key);
			places.push(await place());
		}

		went.push(places);
	});

	assert.deepEqual(went[1], went[0]);
	assert.ok(went[0].includes("host>after") && went[0].includes("frame>typed") && went[0][10] === "last" && went[0].at(-1) === "first", went[0].join(" "));
});

test("keys held, and a click's button, count, place and modifiers: heard as a real one's are, on either side", async () => {
	const heard = await soundsAlike("<!doctype html><button id=one style='width:100px;height:60px'>One</button><input id=field>", [...MOUSE.filter((type) => type.includes("click") || type === "contextmenu" || type === "mousedown"), "keydown", "keyup", "input"], async (at) => {
		await at.keyboard.down("Shift");
		await at.locator("#one").click();
		await at.locator("#field").press("a");
		await at.keyboard.press("ArrowLeft");
		await at.keyboard.up("Shift");
		await at.keyboard.down("b");
		await at.keyboard.down("b");
		await at.keyboard.up("b");
		await at.locator("#one").click({ "button": "right", "position": { "x": 5, "y": 7 } });
		await at.locator("#one").click({ "clickCount": 2, "modifiers": ["Control"] });
		await at.locator("#one").dblclick({ "position": { "x": 20, "y": 7 } });
	});

	assert.ok(heard.some((each) => each.startsWith("contextmenu one")));
	await assert.rejects(ours.locator("body").click({ "trial": true } as object), /Not yet implemented: click's trial\./u);
	await assert.rejects(ours.keyboard.press("Entr"), /Unknown key: "Entr"/u);
});

test("into frames, as Playwright goes: what's in one, and in one in it, and not what's outside", async () => {
	const inner = "<!doctype html><button>Deep</button>";
	const middle = `<!doctype html><h2>In a frame</h2><button>Framed</button><iframe id=deeper style=padding:7px srcdoc='${inner}'></iframe>`;

	await page.setContent(`<!doctype html><button>Top</button><iframe id=one srcdoc="${middle}"></iframe><iframe id=two srcdoc="<button>Other</button>"></iframe>`);
	await page.waitForFunction(() => document.querySelector<HTMLIFrameElement>("#one").contentDocument.querySelector<HTMLIFrameElement>("#deeper")?.contentDocument?.querySelector("button") !== null && document.querySelector<HTMLIFrameElement>("#one").contentDocument.querySelector<HTMLIFrameElement>("#deeper")?.contentDocument?.querySelector("button") !== undefined && document.querySelector<HTMLIFrameElement>("#two").contentDocument.querySelector("button") !== null);
	await page.addScriptTag({ "content": ENGINE });

	const both = async (call) => [await call(page).allTextContents(), await call(ours).allTextContents()];
	const same = async (call, expected) => {
		const [theirs, mine] = await both(call);

		assert.deepEqual(theirs, expected, "Playwright's own");
		assert.deepEqual(mine, theirs);
	};

	await same((where) => where.getByRole("button"), ["Top"]);
	await same((where) => where.frameLocator("#one").getByRole("button"), ["Framed"]);
	await same((where) => where.frameLocator("#one").getByRole("heading"), ["In a frame"]);
	await same((where) => where.frameLocator("#two").locator("button"), ["Other"]);
	await same((where) => where.frameLocator("#one").frameLocator("#deeper").getByText("Deep"), ["Deep"]);
	await same((where) => where.frameLocator("iframe").first().getByRole("button"), ["Framed"]);
	await same((where) => where.frameLocator("iframe").last().getByRole("button"), ["Other"]);
	await same((where) => where.frameLocator("iframe").nth(1).getByRole("button"), ["Other"]);
	await same((where) => where.frameLocator("#nothing").getByRole("button"), []);
	await same((where) => where.frameLocator("#one").locator("h2").getByText("In a frame"), ["In a frame"]);
	await same((where) => where.locator("button").getByText("Top"), ["Top"]);

	const deep = (where) => where.frameLocator("#one").frameLocator("#deeper").getByRole("button").boundingBox();

	assert.deepEqual(await deep(ours), await deep(page), "where it is on the page, as the mouse goes");

	// An action inside one, and waiting on it.
	await ours.frameLocator("#one").getByRole("button").click();
	await expect(ours.frameLocator("#one").frameLocator("#deeper").getByRole("button")).toHaveText("Deep");
	await assert.rejects(expect(ours.frameLocator("#nothing").getByRole("button")).toBeVisible({ "timeout": 200 }), /element\(s\) not found/u);
});

test("toHaveCSS: a property's computed value, a custom property's too, as the browser computes it", async () => {
	await page.setContent("<div id=styled></div>");
	await page.addScriptTag({ "content": ENGINE });
	await page.evaluate(() => {
		const styled = document.querySelector<HTMLElement>("#styled");

		styled.style.setProperty("display", "flex");
		styled.style.setProperty("--tone", "#1e1e1e");
	});

	const computed = await page.evaluate(() => getComputedStyle(document.querySelector("#styled")).getPropertyValue("display"));

	assert.equal(computed, "flex");
	await expect(ours.locator("#styled")).toHaveCSS("display", "flex");
	await expect(ours.locator("#styled")).toHaveCSS("--tone", /^#1e1e1e$/u);
	await assert.rejects(expect(ours.locator("#styled")).toHaveCSS("display", "block", { "timeout": 200 }), /Received: "flex"/u);
	await fresh();
});
