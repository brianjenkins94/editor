// (a run loads this file as a module of its own, with Node's built-ins and nothing else: not util's)
import type { BuildOptions, BuildResult } from "esbuild-wasm";
// eslint-disable-next-line ts/no-restricted-imports -- a run gives this file Node's fs, and no packages
import * as fs from "node:fs";
import * as path from "node:path";

// esbuild as a run has it (D-52): its WebAssembly build, which the run's worker hands over (run/worker.ts), reading
// through this fs.
interface Host { "version": string; "on": (files: typeof fs) => Promise<{ "build": (options: BuildOptions) => Promise<BuildResult> }>; "off": () => Promise<void> }

// eslint-disable-next-line ts/naming-convention -- the host's, as the editor names what it hands a run
const host = (globalThis as unknown as { "__editorEsbuild": Host }).__editorEsbuild;

export const { version } = host;

let building = 0;

// (it's the browser's build, which starts in / and hands back what it built: written here, as Node's writes it)
export async function build(options: BuildOptions): Promise<Partial<BuildResult>> {
	building += 1;

	const { outputFiles, ...result } = await host.on(fs).then(async (esbuild) => esbuild.build({
		...options,
		"absWorkingDir": options.absWorkingDir ?? process.cwd(),
		"write": false
	})).finally(async function() {
		building -= 1;

		if (building === 0) {
			await host.off();
		}
	});

	if (options.write === false) {
		return { ...result, "outputFiles": outputFiles };
	}

	for (const { "path": file, contents } of outputFiles) {
		if (file === "<stdout>") {
			throw new Error("Not yet implemented.");
		}

		fs.mkdirSync(path.dirname(file), { "recursive": true });
		fs.writeFileSync(file, contents);
	}

	return result;
}

function unbuilt(): never {
	throw new Error("Not yet implemented.");
}

export const analyzeMetafile = unbuilt;
export const buildSync = unbuilt;
export const context = unbuilt;
export const formatMessages = unbuilt;
export const transform = unbuilt;
export const transformSync = unbuilt;
