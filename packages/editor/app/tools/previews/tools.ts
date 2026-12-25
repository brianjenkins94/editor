import type { Locator, Op, Outcome, Page } from "@brianjenkins94/playwright";
import type { ToolResult } from "@brianjenkins94/util/mcp/tool";
import type { PreviewDrive, PreviewPicture } from "../../../shell/preview-drive";
import type { ToolFamily, ToolHost } from "../host";
import { defineTool, ok } from "@brianjenkins94/util/mcp/tool";
import { z } from "zod";
import { cut } from "../cut";

const PORT = z.number().int().optional().describe("The preview's port (its window's title: Preview :5173): that server's window you used last. Omit for the window you used last.");

const OPENED_WITHIN_MS = 60_000;
const ACTS_WITHIN_MS = 10_000;

const TARGET = {
	"role": z.string().optional().describe("Its ARIA role, e.g. 'button', 'link', 'textbox', 'checkbox'. Usually with `name`."),
	"name": z.string().optional().describe("With `role`: its accessible name (its text or label), or part of it, in any case."),
	"label": z.string().optional().describe("A field, by its label's text."),
	"placeholder": z.string().optional().describe("A field, by its placeholder."),
	"text": z.string().optional().describe("The innermost element with this text."),
	"testId": z.string().optional().describe("Its data-testid."),
	"css": z.string().optional().describe("A CSS selector, when nothing a person sees tells it apart."),
	"exact": z.boolean().optional().describe("Match the whole of name, label, placeholder or text, and its case."),
	"nth": z.number().int().optional().describe("Which, when several match: 0 is the first, -1 the last. Without it, several matching is an error.")
};

type Target = { [Key in keyof typeof TARGET]?: z.infer<typeof TARGET[Key]> };

type Drive = (call: Omit<PreviewDrive, "port">) => Promise<unknown>;

function drive(request: ToolHost["request"], port: number | undefined, signal: AbortSignal): Drive {
	return async (call) => request("preview.drive", { ...call, "port": port }, signal);
}

async function pageOf(driven: Drive): Promise<Page> {
	const { "Page": DrivenPage } = await import("@brianjenkins94/playwright");

	return new DrivenPage({ "run": async (op: Op) => driven({ "call": "run", "op": op }) as Promise<Outcome> });
}

function located(page: Page, { role, name, label, placeholder, text, testId, css, exact, nth }: Target): Locator | undefined {
	const how = exact === undefined
		? {}
		: { "exact": exact };

	const ways = [
		role === undefined
			? undefined
			: page.getByRole(role, {
					...name === undefined
						? {}
						: { "name": name },
					...how
				}),
		label === undefined ? undefined : page.getByLabel(label, how),
		placeholder === undefined ? undefined : page.getByPlaceholder(placeholder, how),
		text === undefined ? undefined : page.getByText(text, how),
		testId === undefined ? undefined : page.getByTestId(testId),
		css === undefined ? undefined : page.locator(css)
	].filter((way) => way !== undefined);

	if (ways.length > 1 || (name !== undefined && role === undefined)) {
		throw new Error("Say what to act on one way: a role (with a name), a label, a placeholder, a text, a testId or a css.");
	}

	return nth === undefined
		? ways[0]
		: ways[0]?.nth(nth);
}

const previews: ToolFamily = ({ request }) => [
	{
		"timeoutMs": OPENED_WITHIN_MS,
		"tool": defineTool({
			"name": "previews_open",
			"config": {
				"description": "Open a preview window onto a port one of the editor's runs serves, as Preview: Open a Window onto a Port… does, and say where its page is: { address, title }. Start the server first (terminal_run); a dev server, or a package's `dev` script, opens a window itself. Each call opens another window: to go elsewhere in one that's open, use previews_goto.",
				"inputSchema": {
					"port": z.number().int().describe("The port, e.g. 5173.")
				}
			},
			"handler": async ({ port }, { signal }) => {
				const served = (await request("runs.list", undefined, signal) as { "state": string; "port"?: number }[])
					.filter((run) => run.state === "running" && run.port !== undefined)
					.map((run) => run.port);

				if (!served.includes(port)) {
					throw new Error(`No run serves :${String(port)}. ${served.length === 0
						? "None serves a port now."
						: `These are served: ${served.map((each) => `:${String(each)}`).join(", ")}.`}`);
				}

				await request("preview.open", { "port": port, "run": true }, signal);

				return ok(drive(request, port, signal)({ "call": "at" }));
			}
		})
	},
	{
		"timeoutMs": OPENED_WITHIN_MS,
		"tool": defineTool({
			"name": "previews_goto",
			"config": {
				"description": "Send a preview window to an address, as typing it in the window's address bar does, and say where its page is once it's loaded: { address, title }. Another site's page is shown to the person, but the other previews_ tools can't read or use it.",
				"inputSchema": {
					"address": z.string().describe("A path of the window's server (/about), a port a run serves (localhost:4000/about), or a URL."),
					"port": PORT
				}
			},
			"handler": async ({ address, port }, { signal }) => ok(drive(request, port, signal)({ "call": "goto", "address": address }))
		})
	},
	{
		"timeoutMs": 30_000,
		"tool": defineTool({
			"name": "previews_act",
			"config": {
				"description": "Click, type or choose in a preview window's page, as a person does there, and say where the page is after: { address, title }. Say what to act on one way, as Playwright's locators do; it's waited for until it's there, visible, enabled and not covered, for 10 seconds. previews_read says what's on the page by role and name, and previews_screenshot shows it.",
				"inputSchema": {
					"action": z.enum(["click", "dblclick", "hover", "fill", "press", "check", "uncheck", "select"]).describe("fill replaces a field's text with `value`; press presses the key `value` names, e.g. 'Enter' or 'Control+a', on what has focus if nothing else is said; select chooses a select's option by its value or label."),
					"value": z.string().optional().describe("What fill, press and select take."),
					...TARGET,
					"port": PORT
				}
			},
			"handler": async ({ action, value, port, ...target }, { signal }) => {
				const driven = drive(request, port, signal);
				const page = await pageOf(driven);
				const locator = located(page, target) ?? (action === "press"
					? page.locator(":focus")
					: undefined);

				if (locator === undefined) {
					throw new Error(`Say what to ${action}: a role (with a name), a label, a placeholder, a text, a testId or a css.`);
				}

				const options = { "timeout": ACTS_WITHIN_MS };

				if (action === "fill" || action === "press" || action === "select") {
					if (value === undefined) {
						throw new Error(`${action} takes a value.`);
					}

					await locator[action === "select" ? "selectOption" : action](value, options);
				} else {
					await locator[action](options);
				}

				return ok(driven({ "call": "at" }));
			}
		})
	},
	{
		"timeoutMs": 30_000,
		"tool": defineTool({
			"name": "previews_read",
			"config": {
				"description": "What a preview window's page says, as a screen reader would have it and Playwright's ariaSnapshot writes it: where the page is, then a line for each element with a role, its name in quotes and its states, and text, nested as they are. Its roles and names are what previews_act takes. Hidden parts are left out, and what's in an iframe.",
				"inputSchema": {
					"css": z.string().optional().describe("Only what's in the first element this selector finds. Omit for the whole page."),
					"port": PORT
				}
			},
			"handler": async ({ css, port }, { signal }) => {
				const driven = drive(request, port, signal);
				const { address, title } = await driven({ "call": "at" }) as { "address": string; "title": string };
				const said = await (await pageOf(driven)).locator(css ?? "body").first().ariaSnapshot({ "timeout": ACTS_WITHIN_MS });

				// (its lines as they are, not a JSON string's)
				return { "content": [{ "type": "text", "text": `${address} (${title})\n\n${cut(said, "read a part of the page with css")}` }] };
			}
		})
	},
	{
		"timeoutMs": 60_000,
		"tool": defineTool({
			"name": "previews_screenshot",
			"config": {
				"description": "A picture of what a preview window shows of its page, as a PNG, with where the page is. It's drawn again from the page's document, as a page can't photograph a tab: a frame of another site's comes out blank, and what's mid-animation can differ a little.",
				"inputSchema": {
					"port": PORT
				}
			},
			"handler": async ({ port }, { signal }) => {
				const driven = drive(request, port, signal);
				const { data, width, height } = await driven({ "call": "picture" }) as PreviewPicture;
				const said = await ok({ ...await driven({ "call": "at" }) as object, "width": width, "height": height });

				// (util's ToolResult has text alone: debug-mcp hands a picture on, as MCP has them)
				return {
					"content": [
						...said.content,
						{ "type": "image", "data": data, "mimeType": "image/png" }
					]
				} as unknown as ToolResult;
			}
		})
	},
	{
		"timeoutMs": 30000,
		"tool": defineTool({
			"name": "previews_cdp",
			"config": {
				"description": "Send one Chrome DevTools Protocol command to a PREVIEWED APP's page (not the editor's: that's page_eval) and return its result, as the DevTools docked under a preview window does. The editor answers through chobitsu, a JavaScript CDP implementation it adds to the preview's page on first use, so it runs in the app's own realm: Runtime.evaluate (params { expression, returnByValue: true }), DOM.getDocument / DOM.querySelector / DOM.getOuterHTML, CSS.*, DOMStorage.*, Storage.*, Page.*. Events (console messages, network activity) aren't returned, only the command's reply. The Debugger domain lists scripts but can't pause. Needs a preview window open (run the app first).",
				"inputSchema": {
					"method": z.string().describe("The CDP method, e.g. 'Runtime.evaluate' or 'DOM.getDocument'."),
					"params": z.record(z.string(), z.unknown()).optional().describe("The method's params, e.g. { expression: 'document.title', returnByValue: true }."),
					"port": PORT
				}
			},
			"handler": async ({ method, params, port }, { signal }) => {
				const reply = await request("preview.cdp", {
					"port": port,
					"message": JSON.stringify({ "id": 1, "method": method, "params": params ?? {} })
				}, signal);
				const { result, error } = JSON.parse(reply as string) as { "result"?: unknown; "error"?: { "message"?: string } };

				if (error !== undefined) {
					throw new Error(`${method}: ${error.message ?? JSON.stringify(error)}`);
				}

				return ok(result);
			}
		})
	}
];

export default previews;
