import type { Logger } from "@brianjenkins94/util/logger";
import * as path from "node:path";
import * as url from "node:url";
import { isEntry } from "@brianjenkins94/util/env";
import { exec } from "@brianjenkins94/util/exec";
import * as fs from "@brianjenkins94/util/fs";
import { log } from "@brianjenkins94/util/logger";
import { installCommand } from "@brianjenkins94/util/silo/install";

const HERE = path.dirname(url.fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..", "..");
const WEEK = 7 * 24 * 60;

async function run(command: string, args: string[], cwd: string, env = process.env) {
	const { ok, stdout, stderr } = await exec(command, args, { "cwd": cwd, "env": env });

	if (!ok) {
		throw new Error([command, ...args].join(" ") + " failed.\n" + stdout + "\n" + stderr);
	}
}

async function pack(workspaces: string[], parent: Logger = log) {
	using span = parent.span("examples.consumer.outside.pack", { "workspaces": workspaces });

	const env = {
		...process.env,
		"GITHUB_REPOSITORY_OWNER": "brianjenkins94",
		// WORKAROUND: util-publish runs pnpm, which an npm install doesn't bring. It's pnpm 10: the newest needs an install script, which npm skips.
		"PATH": path.join(HERE, "node_modules", ".bin") + path.delimiter + process.env["PATH"]
	};

	// WARN: With CI set, util-publish cuts releases. Without it, it only writes the tarballs.
	delete env["CI"];

	await run("npx", ["util-publish", ...workspaces], ROOT, env);

	return Promise.all(workspaces.map(async function(workspace) {
		const { name, version } = JSON.parse(await fs.readFile(path.join(ROOT, workspace, "package.json")));

		return {
			"name": name,
			"tarball": path.join(ROOT, "docs", workspace + "@" + version + ".tgz")
		};
	}));
}

async function buildOutside(directory: string, parent: Logger = log) {
	using span = parent.span("examples.consumer.outside.build", { "directory": directory });

	const { dependencies, devDependencies } = JSON.parse(await fs.readFile(path.join(HERE, "package.json")));
	const linked = Object.values<string>(dependencies).filter((version) => version.startsWith("file:"));
	// A component made of another depends on that one's tarball on Pages: here, it's the one just packed.
	const overrides = {};

	for (const { name, tarball } of await pack(linked.map((version) => path.relative(ROOT, path.join(HERE, version.slice("file:".length))).replaceAll(path.sep, "/")), span)) {
		await fs.copyFile(tarball, path.join(directory, path.basename(tarball)));
		await fs.rm(tarball);

		dependencies[name] = "file:" + path.basename(tarball);
		overrides[name] = "$" + name;
	}

	for (const entry of [
		"index.html",
		"with-web-awesome.html",
		"src",
		"tsconfig.json",
		"vite.config.ts"
	]) {
		await fs.cp(path.join(HERE, entry), path.join(directory, entry), { "recursive": true });
	}

	await fs.writeFile(path.join(directory, "package.json"), JSON.stringify({
		"private": true,
		"type": "module",
		"dependencies": dependencies,
		"overrides": overrides,
		"devDependencies": {
			// (vite's types reference Node's, which tsc checks in vite.config.ts)
			"@types/node": devDependencies["@types/node"],
			"typescript": devDependencies["typescript"],
			"vite": devDependencies["vite"]
		}
	}, undefined, 2));

	await run("npm", [
		...installCommand("npm", [], WEEK, []),
		"--no-audit",
		"--no-fund"
	], directory);
	await run("npx", ["tsc"], directory);
	await run("npx", ["vite", "build"], directory);
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { launchChromium } = await import("@brianjenkins94/util/playwright/chromium");
	const { preview } = await import("vite");

	const directory = await fs.realpath(await fs.mkdtemp(path.join(fs.tmpdir(), "example-consumer-")));

	try {
		await buildOutside(directory);

		// WARN: Not the build's config: it would load the folder's own Vite, whose native binding Windows can't then delete.
		const server = await preview({
			"root": directory,
			"configFile": false,
			"logLevel": "silent",
			"preview": { "port": 0 }
		});
		const browser = await launchChromium();

		try {
			for (const [scheme, background] of [
				["light", "rgb(255, 255, 255)"],
				["dark", "rgb(30, 30, 30)"]
			] as const) {
				const tab = await browser.newPage({ "colorScheme": scheme });
				const errors: string[] = [];

				tab.on("pageerror", (error) => errors.push(error.message));
				await tab.goto(new URL("with-web-awesome.html", server.resolvedUrls.local[0]).href);
				await tab.waitForSelector("app-window .app-window-controls > *");

				const seen = await tab.evaluate(() => ({
					"background": getComputedStyle(document.documentElement).backgroundColor,
					"controls": [
						...document.querySelectorAll("app-window .app-window-controls > *")
					].map((element) => element.title)
				}));

				assert.deepEqual(seen, {
					"background": background,
					"controls": ["Collapse", "Close"]
				}, scheme);

				// The window's controls draw their icons, though the page registered none.
				await tab.waitForFunction(() => [
					...document.querySelectorAll("app-window .app-window-controls wa-icon")
				].every((icon) => icon.shadowRoot?.querySelector("svg") !== null));

				if (scheme === "light") {
					assert.equal(await tab.locator("wa-button[variant=brand] [part~=base]").evaluate((base) => getComputedStyle(base).backgroundColor), "rgb(0, 122, 204)");

					// An icon button's label is its tooltip, and a disabled one's click reaches nothing.
					assert.deepEqual(await tab.locator("body > icon-button").evaluateAll((buttons) => buttons.map((each) => (each as HTMLElement).title)), ["Count", "Can't count"]);
					await tab.click("body > icon-button:not([disabled])");
					await tab.click("body > icon-button[disabled]", { "force": true });
					assert.equal(await tab.textContent("#clicks"), "1");
				}

				await tab.click("app-window .app-window-controls > :last-child");
				assert.equal(await tab.textContent("#status"), "The window was closed.");
				assert.deepEqual(errors, []);
				await tab.close();
			}
		} finally {
			await browser.close();
			await server.close();
		}
	} finally {
		await fs.rm(directory, { "recursive": true, "force": true });
	}
}
