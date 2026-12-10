import type { ownersOf } from "@brianjenkins94/backlog/ownership";
import * as vscode from "vscode";

const READ = "**/*.{md,ts,tsx,mts,cts,js,jsx,mjs,cjs}";
const EXCLUDE = "**/node_modules/**";
const RECORDS = ".backlog/features";

// The features' records, as backlog's `ownersOf` takes them.
export type Records = Parameters<typeof ownersOf>[0];

export interface WorkspaceView {
	"workspace": () => Promise<{ "files": ReadonlySet<string>; "texts": ReadonlyMap<string, string> }>;
	"records": () => Promise<Records>;
}

// The workspace's files, and the text of each of its code and docs, read once and kept as they change; and its features'
// records, read when asked.
export function workspaceView(context: vscode.ExtensionContext, root: vscode.Uri): WorkspaceView {
	let files: Set<string> | undefined;
	const texts = new Map<string, string>();
	const relative = (uri: vscode.Uri): string | undefined => (uri.path.startsWith(root.path + "/")
		? uri.path.slice(root.path.length + 1)
		: undefined);
	const textOf = async (uri: vscode.Uri): Promise<string | undefined> => Promise.resolve(vscode.workspace.fs.readFile(uri)).then((bytes) => new TextDecoder().decode(bytes), () => undefined);

	let loading: Promise<Set<string>> | undefined;
	const load = async (): Promise<Set<string>> => {
		loading ??= (async () => {
			const listed = new Set((await vscode.workspace.findFiles("**/*", EXCLUDE)).flatMap((uri) => relative(uri) ?? []));

			for (const uri of await vscode.workspace.findFiles(READ, EXCLUDE)) {
				const path = relative(uri);
				const text = path === undefined
					? undefined
					: await textOf(uri);

				if (path !== undefined && text !== undefined) {
					texts.set(path, text);
				}
			}

			files = listed;

			return listed;
		})();

		return loading;
	};

	const everything = vscode.workspace.createFileSystemWatcher("**/*");
	const read = vscode.workspace.createFileSystemWatcher(READ);
	const reread = async (uri: vscode.Uri): Promise<void> => {
		const path = relative(uri);
		const text = path === undefined || files === undefined
			? undefined
			: await textOf(uri);

		if (path !== undefined && text !== undefined) {
			texts.set(path, text);
		}
	};

	context.subscriptions.push(everything, read, everything.onDidCreate((uri) => {
		const path = relative(uri);

		if (path !== undefined && !path.includes("node_modules/")) {
			files?.add(path);
		}
	}), everything.onDidDelete((uri) => {
		const path = relative(uri);

		if (path !== undefined) {
			files?.delete(path);
			texts.delete(path);
		}
	}), read.onDidCreate(reread), read.onDidChange(reread));

	return {
		"workspace": async () => ({ "files": await load(), "texts": texts }),
		"records": async function() {
			const folder = vscode.Uri.joinPath(root, RECORDS);
			const names = await Promise.resolve(vscode.workspace.fs.readDirectory(folder)).then((entries) => entries.filter(([name, type]) => type === vscode.FileType.File && /^[A-Z]+-\d+\b.*\.json$/u.test(name)).map(([name]) => name), () => []);
			const features: Records["features"] = {};

			for (const name of names) {
				try {
					features[/^[A-Z]+-\d+/u.exec(name)[0]] = JSON.parse(await textOf(vscode.Uri.joinPath(folder, name)) ?? "") as Records["features"][string];
				} catch {
					// (a record that isn't JSON yet: backlog check says so)
				}
			}

			return { "features": features };
		}
	};
}
