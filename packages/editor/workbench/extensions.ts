import type { RegisterLocalExtensionResult, RegisterLocalProcessExtensionResult } from "@brianjenkins94/monaco-vscode-api/main";
import type * as vscodeApi from "vscode";
import { ExtensionHostKind, registerExtension } from "@brianjenkins94/monaco-vscode-api/main";

type Manifest = Parameters<typeof registerExtension>[0] & { "browser"?: string; "files"?: unknown };

// A folder's extension runs here, in the page or a worker of it: the files it's given are URLs this page serves.
export type LocalKind = ExtensionHostKind.LocalProcess | ExtensionHostKind.LocalWebWorker;

export type Registered<Kind extends LocalKind> = Kind extends ExtensionHostKind.LocalProcess ? RegisterLocalProcessExtensionResult : RegisterLocalExtensionResult;

export function registerExtensionFolder<Kind extends LocalKind>(manifest: Manifest, base: URL, kind: Kind): Registered<Kind> {
	if (typeof manifest.browser !== "string") {
		throw new TypeError("its package.json names no `browser` entry (a web extension's)");
	}

	const files = Array.isArray(manifest.files)
		? manifest.files
		: [];
	const odd = files.find((file) => typeof file !== "string" || file === "" || file.endsWith("/") || /[*?]/u.test(file));

	if (odd !== undefined) {
		throw new TypeError(`its package.json's files lists ${JSON.stringify(odd)}: each is a file's path in its folder`);
	}

	const extension = registerExtension(manifest, kind as ExtensionHostKind.LocalWebWorker);

	for (const file of [manifest.browser, ...files as string[]].map((each) => each.replace(/^\.\//u, ""))) {
		extension.registerFileUrl("./" + file, new URL(file, base).href);
	}

	return extension as Registered<Kind>;
}

// `publisher`, where the module stands in for an extension a workspace's settings name, as ESLint's is vscode-eslint.
export interface OwnExtension { "name": string; "publisher"?: string; "contributes": NonNullable<Manifest["contributes"]> }

// A workbench module declares its commands, debuggers and tasks in an extension of its own, and answers them with that
// extension's API: VS Code lets only the extension that declares a debugger answer it (D-48), and takes a formatter
// by its extension's id. Its code only waits: an extension without any is one VS Code deduces the kind of from what it
// declares, and a debugger makes it a workspace extension, disabled here, where only web ones run. Code makes it a web
// extension, as the bridge is.
//
// `answered` resolves once the modules answer what they declare. A command is in the palette, and F5 has a debugger, as
// soon as they're declared, and VS Code fails or drops one nothing answers yet; it waits for an extension to have started,
// though, so this one has once `answered` resolves. A command it declares starts it, and so does what's in `startsOn`.
export async function ownApi(extension: OwnExtension, answered: Promise<void>, startsOn: string[] = []): Promise<typeof vscodeApi> {
	const waited = `editor.answered.${extension.name}`;

	Reflect.set(globalThis, waited, answered);

	const registered = registerExtension({
		"name": extension.name,
		"publisher": extension.publisher ?? "brianjenkins94",
		"version": "0.0.1",
		"engines": {
			"vscode": "*"
		},
		"browser": "extension.js",
		"activationEvents": startsOn,
		"contributes": extension.contributes
	}, ExtensionHostKind.LocalProcess);

	// (run in this page, where the promise is)
	registered.registerFileUrl("./extension.js", `data:text/javascript,${encodeURIComponent(`exports.activate = async () => globalThis[${JSON.stringify(waited)}];`)}`);

	return registered.getApi();
}

function folderOf(given: string): URL | undefined {
	try {
		const url = new URL(given, location.href);
		const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";

		if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
			return undefined;
		}

		return url.pathname.endsWith("/package.json")
			? new URL(".", url)
			: new URL(url.pathname.endsWith("/")
					? url.href
					: url.href + "/");
	} catch {
		return undefined;
	}
}

function followChanges(base: URL): void {
	if (base.protocol !== "http:") {
		return;
	}

	const changes = new EventSource(new URL("__changes", base));
	let opened = false;

	changes.addEventListener("open", () => {
		opened = true;
	});
	changes.addEventListener("error", () => {
		if (!opened) {
			changes.close();
		}
	});
	changes.addEventListener("change", () => {
		window.top?.location.reload();
	});
}

async function siteExtensions(): Promise<string[]> {
	const root = new URL(location.pathname.slice(0, location.pathname.indexOf("/__vscode__/") + 1) || "/", location.href);

	try {
		const response = await fetch(new URL("extensions.json", root));
		const listed = response.ok
			? await response.json() as unknown
			: undefined;

		return Array.isArray(listed)
			? listed.filter((each): each is string => typeof each === "string").map((each) => new URL(each, root).href)
			: [];
	} catch {
		return [];
	}
}

// The addresses this browser has loaded an extension from as ?extension= since the person said to.
const LOADED_KEY = "editor:extensions:loaded";

function loadedBefore(): string[] {
	try {
		const loaded = JSON.parse(localStorage.getItem(LOADED_KEY) ?? "[]") as unknown;

		return Array.isArray(loaded)
			? loaded.filter((each): each is string => typeof each === "string")
			: [];
	} catch {
		return [];
	}
}

// An extension runs with the workspace in reach, and can send it anywhere, so one from an address nobody's loaded here
// before waits for the person to say so: the site's own (extensions.json) are the site's choice.
async function allowed(vscode: typeof vscodeApi, base: URL): Promise<boolean> {
	if (loadedBefore().includes(base.href)) {
		return true;
	}

	const load = "Load";
	const answer = await vscode.window.showWarningMessage(`Load the extension at ${base.href}?`, {
		"modal": true,
		"detail": "The address asked for it. An extension can read every file in the workspace and send it anywhere."
	}, load);

	if (answer !== load) {
		return false;
	}

	localStorage.setItem(LOADED_KEY, JSON.stringify([
		...loadedBefore(),
		base.href
	]));

	return true;
}

export async function loadContributedExtensions(vscode: typeof vscodeApi, log: { "error": (message: string, fields?: Record<string, unknown>) => void }): Promise<void> {
	const site = await siteExtensions();

	for (const given of new Set([
		...site,
		...new URLSearchParams(location.search).getAll("extension")
	])) {
		const base = folderOf(given);

		if (base === undefined) {
			void vscode.window.showErrorMessage(`Not loading the extension at ${given}: an extension loads from https (or http://localhost on this machine).`);
		} else if (site.includes(given) || await allowed(vscode, base)) {
			try {
				const response = await fetch(new URL("package.json", base));

				if (!response.ok) {
					throw new Error(`its package.json answered ${response.status}`);
				}

				await registerExtensionFolder(await response.json() as Manifest, base, ExtensionHostKind.LocalWebWorker).whenReady();
				followChanges(base);
			} catch (error) {
				log.error("contributed extension failed to load", {
					"url": base.href,
					"error": String(error)
				});
				void vscode.window.showErrorMessage(`Couldn't load the extension at ${base.href}: ${error instanceof Error
					? error.message
					: String(error)}`);
			}
		}
	}
}
