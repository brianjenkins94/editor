/** Each of the editor's extensions (`<name>:extension`): the folder build.ts built it into (bundledExtension), relative to
 *  the workbench, and its manifest — `browser` its entry there, `files` what else is. */
declare module "*:extension" {
	const extension: { "base": string; "manifest": Parameters<typeof import("@brianjenkins94/monaco-vscode-api/main").registerExtension>[0] & { "browser": string; "files"?: string[] } };

	export default extension;
}

/** The commit being built (build.ts, `releasePlugin`): what the editor's error reports say they came from. */
declare module "editor:release" {
	const release: string;

	export default release;
}

/** settings-defaults.jsonc, parsed — registered as the editor's configuration defaults (see snapshot.ts). */
declare module "editor:settings-defaults" {
	const defaults: Record<string, unknown>;

	export default defaults;
}
/** The cspell language server bundled to an ESM string (imported by server-host, run by almostnode). */
/** The page runtime of runtime evidence (previews/page-script.ts), bundled to a script's text. */
declare module "previews:page-evidence" {
	const code: string;

	export default code;
}

declare module "cspell:server-node" {
	const code: string;

	export default code;
}

declare module "diff3" {
	export default function diff3Merge(a: string[], o: string[], b: string[]): { "ok"?: string[]; "conflict"?: { "a": string[]; "o": string[]; "b": string[] } }[];
}

/** Vite `?raw` imports — file contents as a string (used to register the TS server plugin source). */
declare module "*?raw" {
	const content: string;

	export default content;
}
