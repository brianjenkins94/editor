import type { Logger, ViteDevServer } from "vite";
import { execFile } from "node:child_process";
import * as path from "node:path";
import * as url from "node:url";
import { promisify } from "node:util";
import * as fs from "@brianjenkins94/util/fs";
import { keepBuilt, keptBuilt } from "./kept";

const COMPONENT = url.fileURLToPath(new URL("../../../components/monaco-vscode-api/", import.meta.url));

// The component's own modules, which its dist is built from, or none where it can't be built: in a clone nobody has
// installed it in, as in the editor, it's served as it's published (D-53).
function componentSources(): string[] {
	if (!["demo", "node_modules"].every((folder) => fs.existsSync(path.join(COMPONENT, folder)))) {
		return [];
	}

	return [COMPONENT, path.join(COMPONENT, "architecture")].flatMap((folder) => fs.readdirSync(folder).filter((name) => name.endsWith(".ts")).map((name) => path.join(folder, name)));
}

export const isComponentBuilt = (): boolean => componentSources().length === 0 || keptBuilt("component") !== undefined;

// Built by its own Vite, as its `npm run build` does.
export async function buildComponent(): Promise<void> {
	const since = Date.now();

	await promisify(execFile)(process.execPath, [path.join(COMPONENT, "node_modules/vite/bin/vite.js"), "build"], { "cwd": COMPONENT, "maxBuffer": 2 ** 26 });
	keepBuilt("component", since, componentSources(), [path.join(COMPONENT, "dist", "main.js")]);
}

// Its dist is served as it is, so a page has a change to it once that's built, and is loaded again then (F-137).
export function watchComponent({ watcher, ws }: Pick<ViteDevServer, "watcher" | "ws">, logger: Logger): void {
	const sources = new Set(componentSources());
	let changed = false;
	let building = false;

	async function build(): Promise<void> {
		building = true;

		// (changed as it was built, it's built again)
		while (changed) {
			changed = false;

			try {
				await buildComponent();
				logger.info("monaco-vscode-api is built");
				ws.send({ "type": "full-reload" });
			} catch (error) {
				logger.error(`monaco-vscode-api didn't build: ${String(error)}`);
			}
		}

		building = false;
	}

	watcher.add([...sources]);
	watcher.on("change", function(file) {
		if (sources.has(path.resolve(file))) {
			changed = true;
			logger.info(`building monaco-vscode-api: ${path.basename(file)} changed...`);

			if (!building) {
				void build();
			}
		}
	});
}
