import * as assert from "node:assert/strict";
import { createServer } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import * as url from "node:url";
import * as fs from "@brianjenkins94/util/fs";
import { launchChromium } from "@brianjenkins94/util/playwright/chromium";

const PAGE = `<!doctype html><script type="module">
import { dataChannelTransport, joinLobby } from "/rtc.js";

const me = new URL(location.href).searchParams.get("name");
const links = new Set();

globalThis.heard = [];
globalThis.hosts = false;
globalThis.say = (text) => links.forEach((transport) => transport.send(me + " " + text));

joinLobby("match", {
	"onHost": () => { globalThis.hosts = true; },
	"onLink": (link) => {
		const transport = dataChannelTransport(link.channel);

		links.add(transport);
		transport.listen((message) => heard.push(message));
		void link.closed.then(() => links.delete(transport));
	}
});
</script>`;

test("a browser's pages link to one of them over WebRTC, and to the next when it goes", async function() {
	const rtc = stripTypeScriptTypes(await fs.readFile(url.fileURLToPath(new URL("../src/rtc.ts", import.meta.url)), "utf8"));
	const server = createServer(function(request, response) {
		response.writeHead(200, {
			"content-type": request.url === "/rtc.js"
				? "text/javascript"
				: "text/html"
		}).end(request.url === "/rtc.js"
			? rtc
			: PAGE);
	});

	await new Promise<void>(function(resolve) {
		server.listen(0, "127.0.0.1", resolve);
	});

	const { port } = server.address() as { "port": number };
	const browser = await launchChromium();

	try {
		const context = await browser.newContext();

		async function opened(name: string) {
			const page = await context.newPage();

			await page.goto(`http://127.0.0.1:${String(port)}/?name=${name}`);

			return page;
		}

		type Page = Awaited<ReturnType<typeof opened>>;

		// (said until it's heard: a link takes a moment to be made)
		async function hears(to: Page, from: Page, text: string) {
			while (!await to.evaluate((heard) => globalThis["heard"].includes(heard), text)) {
				await from.evaluate((said) => globalThis["say"](said), text.split(" ")[1]);
				await to.waitForTimeout(50);
			}
		}

		const first = await opened("first");

		await first.waitForFunction(() => globalThis["hosts"]);

		const second = await opened("second");
		const third = await opened("third");

		await hears(first, second, "second hello");
		await hears(second, first, "first hello");
		await hears(first, third, "third hello");
		assert.deepEqual(await third.evaluate(() => globalThis["heard"].filter((said) => said.startsWith("second"))), [], "guests are linked to the host alone");

		await first.close();

		const [host, guest] = await second.waitForFunction(() => globalThis["hosts"], undefined, { "timeout": 5000 }).then(() => [second, third]);

		await hears(host, guest, "third again");
		await hears(guest, host, "second again");
		assert.equal(await guest.evaluate(() => globalThis["hosts"]), false);
	} finally {
		await browser.close();
		server.close();
	}
});
