/**
 * The session of a suite that is itself run in the editor (`node --test test/agent-tools/search.ts`, in its terminal, or
 * Run File): what architecture-harness.ts gives one run on a machine, of an editor in a preview window, as a spec has.
 * ARCH_URL is that editor's address, as it is there: this workspace's own, once `npm run dev` serves it; without one, the
 * editor the suite runs in.
 */
import { until } from "@brianjenkins94/util/until";
import { chromium } from "playwright";

import { seenOver } from "../architecture-harness";
import { openEditor, openFile, openTerminal, READABLE_TERMINAL, runCommand } from "./editor";

const BOOT_MS = 90_000;

export async function startSession() {
	const at = process.env["ARCH_URL"];

	// (with nothing serving there, the window would be this editor's own, where they share an address, and the suite pass on it)
	if (at !== undefined) {
		await fetch(at);
	}

	const browser = await chromium.launch();
	const page = await browser.newPage();
	const workbench = await openEditor(page, READABLE_TERMINAL, { "at": at });

	// `fn` called in the workbench's own realm, as a Frame's evaluate does.
	const evaluate = async (fn, arg?: unknown) => page.evaluate(([source, given]) => document.querySelector<HTMLIFrameElement>("iframe[title='editor']").contentDocument.querySelector("iframe").contentWindow["eval"](`(${source})`)(given), [
		String(fn),
		arg
	]);
	const request = async (subject: string, data?: unknown, timeoutMs?: number) => evaluate(([sentSubject, sentData, sentTimeoutMs]) => globalThis.__architecture.request(sentSubject, sentData, sentTimeoutMs), [subject, data, timeoutMs]);
	const eventually = async (what, probe, timeoutMs = 30_000) => until(what, probe, { "timeoutMs": timeoutMs, "intervalMs": 250 });

	await eventually("the editor's boot", async () => evaluate(() => globalThis.__architecture?.snapshot().nodes.some((node) => node.id === "bridge" && node.state === "alive")), BOOT_MS);

	// What the root prints, which is every record the hub tree collects, and what the architecture view shows: read
	// each second, all session long.
	await page.evaluate(() => {
		const { console } = document.querySelector<HTMLIFrameElement>("iframe[title='editor']").contentWindow as unknown as typeof globalThis;
		const lines = [];

		globalThis.__printed = lines;

		for (const method of [
			"debug",
			"error",
			"info",
			"log",
			"warn"
		]) {
			const print = console[method];

			console[method] = (...said) => {
				lines.push(said.map((each) => (typeof each === "string"
					? each
					: JSON.stringify(each))).join(" "));
				print.apply(console, said);
			};
		}
	});

	const printed: string[] = [];
	const over = seenOver();
	const look = async () => {
		printed.push(...await page.evaluate(() => globalThis.__printed.splice(0)));
		over.take(await evaluate(() => globalThis.__architecture.snapshot()));
	};
	// (one asked as the editor closes isn't answered)
	const looking = setInterval(() => { void look().catch(() => undefined); }, 1000);

	return {
		"page": page,
		"workbench": () => ({
			"locator": workbench.locator.bind(workbench),
			"evaluate": evaluate
		}),
		"printed": () => printed,
		"seen": over.seen,
		"request": request,
		"eventually": eventually,
		"command": async (title: string) => runCommand(workbench, title),
		"open": async (file: string) => openFile(workbench, file),
		"terminal": async (command: string, { fresh = false } = {}) => {
			if (!fresh) {
				throw new Error("Not yet implemented.");
			}

			await (await openTerminal(workbench)).input.pressSequentially(command + "\n");
		},
		"close": async () => {
			clearInterval(looking);
			await browser.close();
		}
	};
}
