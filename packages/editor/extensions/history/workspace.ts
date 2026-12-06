import * as vscode from "vscode";

const READ = "**/*.{md,ts,tsx,mts,cts,js,jsx,mjs,cjs}";
const EXCLUDE = "**/node_modules/**";
const RECORDS = ".backlog/features";

// A feature's record, as much of it as says what's its: its parent, the files it owns and the ways in it claims.
export interface Owning { "parent"?: string; "owns"?: string[]; "ways"?: string[] }

export interface WorkspaceView {
	"workspace": () => Promise<{ "files": ReadonlySet<string>; "texts": ReadonlyMap<string, string> }>;
	"records": () => Promise<Map<string, Owning>>;
}

function covers(entry: string, path: string): boolean {
	return entry === path || (entry.endsWith("/") && path.startsWith(entry));
}

function ancestry(records: ReadonlyMap<string, Owning>, id: string): string[] {
	const ancestors: string[] = [];

	for (let parent = records.get(id)?.parent; parent !== undefined && !ancestors.includes(parent); parent = records.get(parent)?.parent) {
		ancestors.push(parent);
	}

	return ancestors;
}

// (of features that all claim a thing, the ones no other of them is inside: a child's claim is closer than its parent's)
function nearest(records: ReadonlyMap<string, Owning>, owners: string[]): string[] {
	return owners.filter((owner) => !owners.some((other) => other !== owner && ancestry(records, other).includes(owner)));
}

// The features whose records own `path`, as backlog's `ownersOf` finds them (F-1).
export function ownersOf(records: ReadonlyMap<string, Owning>, path: string): string[] {
	return nearest(records, [...records].filter(([, record]) => (record.owns ?? []).some((entry) => covers(entry, path))).map(([id]) => id));
}

// The features whose records claim the way in `key` (`hub request|code.reach`), as backlog's `featureOfWay` does.
export function claiming(records: ReadonlyMap<string, Owning>, key: string): string[] {
	return nearest(records, [...records].filter(([, record]) => (record.ways ?? []).includes(key)).map(([id]) => id));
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
			const records = new Map<string, Owning>();

			for (const name of names) {
				try {
					records.set(/^[A-Z]+-\d+/u.exec(name)[0], JSON.parse(await textOf(vscode.Uri.joinPath(folder, name)) ?? "") as Owning);
				} catch {
					// (a record that isn't JSON yet: backlog check says so)
				}
			}

			return records;
		}
	};
}
