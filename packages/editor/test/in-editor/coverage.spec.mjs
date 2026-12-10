import { expect, test } from "@playwright/test";
import { openEditor, openFile } from "./editor.mjs";

test("Each realm of an editor's says which editor it's in, VS Code's workers too, so one editor isn't credited with what another ran", async ({ page }) => {
	const workbench = await openEditor(page, { "a.ts": "export const a = 1;\n" });

	await openFile(workbench, "a.ts");

	// What each realm that heard is called: this editor's, and the one's the spec runs in.
	const realms = () => page.evaluate(async () => {
		const channel = new BroadcastChannel("editor.coverage");
		const nonce = crypto.randomUUID();
		const names = [];

		channel.onmessage = ({ data }) => {
			if (data.answer === nonce) {
				names.push(data.realm.slice(0, data.realm.indexOf(":")));
			}
		};
		channel.postMessage({ "ask": "realms", "nonce": nonce });
		await new Promise((resolve) => {
			setTimeout(resolve, 1000);
		});
		channel.close();

		const own = globalThis.__evidence.realm.split(":")[0];

		return {
			"own": names.filter((name) => name === own).length,
			"outer": names.filter((name) => own.startsWith(name + "/")).length,
			"shared": names.filter((name) => name === "shared").length
		};
	});

	let named = await realms();

	// (the shell, its app, the workbench, the extension host and its two TypeScript servers, as each starts)
	for (let tries = 0; named.own < 6 && tries < 30; tries += 1) {
		await page.waitForTimeout(1000);
		named = await realms();
	}

	expect(named.own).toBeGreaterThanOrEqual(6);
	expect(named.outer).toBeGreaterThan(0);
	// (the service worker is every editor's)
	expect(named.shared).toBeLessThanOrEqual(1);
});
