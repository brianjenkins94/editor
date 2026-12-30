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

// How ESLint's bundle is made, hashed (build/eslint.ts), so an editor served in another knows whether that one's is its own.
declare module "editor:eslint-made-by" {
	const madeBy: string;

	export default madeBy;
}

// Playwright's own page script, from the installed playwright-core (build/playwright.ts).
declare module "editor:playwright-page-script" {
	const script: string;

	export default script;
}

// The devices Playwright has options for, from the same.
declare module "editor:playwright-devices" {
	const devices: Record<string, Record<string, unknown>>;

	export default devices;
}

// Playwright's own `expect`, from the same: made, given what it takes from playwright-core.
declare module "editor:playwright-expect" {
	const library: Parameters<typeof import("@brianjenkins94/playwright").expectOf>[0];

	export default library;
}

// What a BABLR parse depends on, hashed (build/bablr.ts), so the parses its worker keeps are told apart by it.
declare module "editor:bablr-version" {
	const version: string;

	export default version;
}

/** settings-defaults.jsonc, parsed — registered as the editor's configuration defaults (see snapshot.ts). */
declare module "editor:settings-defaults" {
	const defaults: Record<string, unknown>;

	export default defaults;
}

// The workspace's files (snapshot.ts) and the packages' types (package-types.ts), each a file's path and its text.
declare module "editor:workspace" {
	const files: import("./build/snapshot").SnapshotFile[];

	export default files;
}

declare module "editor:types" {
	const files: import("./build/snapshot").SnapshotFile[];

	export default files;
}
