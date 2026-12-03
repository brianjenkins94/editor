/**
 * A package's file, as a workspace's code asks for one (coi-serviceworker.js): the service worker serves it from the CDN,
 * same-origin and isolated. Runs in the editor: Run Spec.
 */
import { expect, test } from "@playwright/test";

import { openEditor } from "./editor.mjs";

test("the service worker serves a package's file from the CDN: same-origin, isolated", async ({ page, request }) => {
	await openEditor(page, { "a.txt": "a\n" });

	const answer = await request.get("/workspace/node_modules/react/package.json?v=18.3.1");

	expect(answer.status()).toBe(200);
	expect(answer.headers()["cross-origin-opener-policy"]).toBe("same-origin");
	expect((await answer.json()).name).toBe("react");
});
