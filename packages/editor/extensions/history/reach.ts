import type { Feature } from "@brianjenkins94/util/silo/features";
import type { DeclarationGraph } from "@brianjenkins94/util/silo/graph";
import type { Owning, WorkspaceView } from "./workspace";
import * as vscode from "vscode";
import { priceOf } from "./cost";
import { claiming, ownersOf } from "./workspace";

const NAMED = 100;

const TEST_FILE = /(?:^|\/)tests?\/|(?:^|[./_-])(?:test|spec)[._-]/u;

interface Place {
	"file": string;
	"line": number;
	"text": string;
}

interface Reach {
	"ready": true;
	"way": { "key": string; "facet": string; "id": string; "sides": string[] };
	"features": string[];
	"registered": Place[];
	"frees": { "declarations": number; "files": string[]; "lines": number; "bytes": number };
	"byHand": Place[];
	"named": Place[];
	"tests": Place[];
	"docs": Place[];
	"counts": { "named": number; "tests": number; "docs": number };
}

export interface ReachView {
	"read": (features: ReadonlyMap<string, Feature>, graph: DeclarationGraph) => void;
}

// The features a way in is of: the records that claim it, or else those owning where it's registered.
function ownersOfWay(records: ReadonlyMap<string, Owning>, way: Feature): string[] {
	const claimed = claiming(records, way.key);

	return claimed.length > 0
		? claimed
		: [
				...new Set(way.ranges.flatMap((range) => ownersOf(records, range.file)))
			];
}

export function reachView(context: vscode.ExtensionContext, root: vscode.Uri, view: WorkspaceView): ReachView {
	let program: { "features": ReadonlyMap<string, Feature>; "graph": DeclarationGraph } | undefined;
	const relative = (uri: vscode.Uri): string | undefined => (uri.scheme === root.scheme && uri.path.startsWith(root.path + "/")
		? uri.path.slice(root.path.length + 1)
		: undefined);
	const lineAt = (text: string, offset: number): number => text.slice(0, offset).split("\n").length;
	const textOf = async (file: string): Promise<string | undefined> => Promise.resolve(vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, file))).then((bytes) => new TextDecoder().decode(bytes), () => undefined);

	const wayOf = (target: string): Feature | { "matches": string[]; "found": number } => {
		const ways = [
			...program?.features.values() ?? []
		];
		const matching = ways.filter((way) => way.key === target || way.id === target);

		if (matching.length === 1) {
			return matching[0];
		}

		const close = matching.length > 1
			? matching
			: ways.filter((way) => way.key.includes(target) || target.includes(way.id));

		return {
			"matches": close.slice(0, 20).map((way) => way.key),
			"found": matching.length
		};
	};

	async function reachOf(way: Feature): Promise<Reach> {
		const { files, texts } = await view.workspace();
		const records = await view.records();
		const manifests = new Map<string, string>();

		for (const file of [...files].filter((each) => /(?:^|\/)package\.json$/u.test(each) && !each.includes("node_modules/"))) {
			const text = await textOf(file);

			if (text !== undefined) {
				manifests.set(file, text);
			}
		}

		const read = (file: string): string | undefined => texts.get(file) ?? manifests.get(file);
		const placeAt = (file: string, offset: number): Place => {
			const text = read(file) ?? "";
			const line = lineAt(text, offset);

			return {
				"file": file,
				"line": line,
				"text": (text.split("\n")[line - 1] ?? "").trim().slice(0, 200)
			};
		};

		const owners = ownersOfWay(records, way);
		const graph = program?.graph ?? {
			"fingerprints": new Map(),
			"nodes": () => [],
			"edges": () => []
		};
		// (a file another feature owns is that feature's, with what it reaches: it's never freed)
		const price = priceOf(graph, [
			...program?.features.values() ?? []
		].flatMap((each) => each.roots), { "roots": way.roots }, read, (file) => ownersOf(records, file).some((owner) => !owners.includes(owner)));
		const escaped = way.id.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
		const naming = new RegExp(/^[A-Za-z_$][\w$]*$/u.test(way.id)
			? `(?<![\\w$])${escaped}(?![\\w$])`
			: `["'\`]${escaped}["'\`]`, "u");
		const named: Place[] = [];
		const docs: Place[] = [];

		const searched = [...texts].filter(([file]) => !file.includes("node_modules/"));

		for (const [file, text] of searched.sort(([left], [right]) => left.localeCompare(right))) {
			const isDoc = file.endsWith(".md");
			const registered = way.ranges.filter((range) => range.file === file).map((range) => [
				lineAt(text, range.start),
				lineAt(text, range.end)
			]);

			for (const [index, line] of text.split("\n").entries()) {
				if (naming.test(line) && !registered.some(([from, to]) => index + 1 >= from && index + 1 <= to)) {
					(isDoc ? docs : named).push({
						"file": file,
						"line": index + 1,
						"text": line.trim().slice(0, 200)
					});
				}
			}
		}

		const code = named.filter(({ file }) => !TEST_FILE.test(file));
		const tests = named.filter(({ file }) => TEST_FILE.test(file));
		const whole = new Set(price.files);

		return {
			"ready": true,
			"way": {
				"key": way.key,
				"facet": way.facet,
				"id": way.id,
				"sides": way.sides
			},
			"features": owners,
			"registered": way.ranges.map((range) => placeAt(range.file, range.start)),
			"frees": {
				"declarations": price.declarations.length,
				"files": price.files,
				"lines": price.lines,
				"bytes": price.bytes
			},
			// (its code in a file it shares: what deleting files can't take out alone)
			"byHand": price.declarations.filter((id) => !whole.has(id.slice(0, id.indexOf("#")))).flatMap((id) => {
				const range = program?.graph.range?.(id);
				const file = range?.file ?? id.slice(0, id.indexOf("#"));

				return whole.has(file)
					? []
					: [
							range === undefined
								? {
										"file": file,
										"line": 1,
										"text": id.slice(id.indexOf("#") + 1)
									}
								: placeAt(range.file, range.start)
						];
			}).slice(0, NAMED),
			"named": code.slice(0, NAMED),
			"tests": tests.slice(0, NAMED),
			"docs": docs.slice(0, NAMED),
			"counts": { "named": code.length, "tests": tests.length, "docs": docs.length }
		};
	}

	const waysAt = (file: string, offset: number): Feature[] => [
		...program?.features.values() ?? []
	].filter((way) => way.ranges.some((range) => range.file === file && offset >= range.start && offset <= range.end));

	async function show(way: Feature): Promise<void> {
		const reach = await reachOf(way);

		type Item = vscode.QuickPickItem & { "place"?: Place };
		const items: Item[] = [];
		const group = (label: string, places: Place[], count = places.length): void => {
			if (places.length > 0) {
				items.push({
					"label": count > places.length
						? `${label} (${String(places.length)} of ${String(count)})`
						: `${label} (${String(count)})`,
					"kind": vscode.QuickPickItemKind.Separator
				});
				items.push(...places.map((place) => ({
					"label": place.text === ""
						? place.file
						: place.text,
					"description": `${place.file}:${String(place.line)}`,
					"place": place
				})));
			}
		};

		group("Registered", reach.registered);
		group("Would go whole", reach.frees.files.map((file) => ({ "file": file, "line": 1, "text": file })));
		group("Left by hand, in files it shares", reach.byHand);
		group("Code naming it", reach.named, reach.counts.named);
		group("Tests naming it", reach.tests, reach.counts.tests);
		group("Docs naming it", reach.docs, reach.counts.docs);

		const pick = vscode.window.createQuickPick<Item>();
		const open = async (place: Place, preview: boolean): Promise<void> => {
			const at = new vscode.Position(place.line - 1, 0);

			await vscode.window.showTextDocument(vscode.Uri.joinPath(root, place.file), {
				"selection": new vscode.Range(at, at),
				"preview": true,
				"preserveFocus": preview
			});
		};

		pick.title = `${way.facet} ${way.id}: ${reach.features.length === 0
			? "no feature owns it"
			: reach.features.join(", ")}`;
		const counted = (count: number, one: string): string => `${String(count)} ${one}${count === 1
			? ""
			: "s"}`;
		const whole = reach.frees.files.length === 0
			? ""
			: `; ${counted(reach.frees.files.length, "file")} would go whole`;

		pick.placeholder = reach.frees.declarations === 0
			? "Only it reaches nothing: taking it out frees no code"
			: `Only it reaches ${counted(reach.frees.declarations, "declaration")}, ${counted(reach.frees.lines, "line")}${whole}`;
		pick.matchOnDescription = true;
		pick.items = items;
		pick.onDidChangeActive(([item]) => {
			if (item?.place !== undefined) {
				void open(item.place, true);
			}
		});
		pick.onDidAccept(() => {
			const [item] = pick.selectedItems;

			pick.hide();

			if (item?.place !== undefined) {
				void open(item.place, false);
			}
		});
		pick.onDidHide(() => {
			pick.dispose();
		});
		pick.show();
	}

	context.subscriptions.push(
		vscode.commands.registerCommand("history.reach", async (target: unknown) => {
			if (program === undefined || typeof target !== "string" || target.trim() === "") {
				return program === undefined
					? { "ready": false }
					: undefined;
			}

			const way = wayOf(target.trim());

			return "matches" in way
				? { "ready": true, ...way }
				: reachOf(way);
		}),
		vscode.commands.registerCommand("history.reach.show", async (key?: unknown) => {
			if (program === undefined) {
				void vscode.window.showInformationMessage("History hasn't read the program yet: open a TypeScript file, and ask again in a moment.");

				return;
			}

			const editor = vscode.window.activeTextEditor;
			const path = editor === undefined
				? undefined
				: relative(editor.document.uri);
			const named = typeof key === "string"
				? wayOf(key)
				: undefined;
			const here = path === undefined || editor === undefined
				? []
				: waysAt(path, editor.document.offsetAt(editor.selection.active));
			const asked = named !== undefined && !("matches" in named)
				? named
				: undefined;
			let way = asked ?? (here.length === 1
				? here[0]
				: undefined);

			if (way === undefined) {
				const records = await view.records();
				const choices = (here.length > 1
					? here
					: [
							...program.features.values()
						]).toSorted((left, right) => left.key.localeCompare(right.key));
				const chosen = await vscode.window.showQuickPick(choices.map((each) => ({
					"label": `${each.facet} ${each.id}`,
					"description": ownersOfWay(records, each).join(", "),
					"way": each
				})), { "title": "What a way in reaches", "placeHolder": "A command, hub request, agent tool, core module, setting, view…", "matchOnDescription": true });

				way = chosen?.way;
			}

			if (way !== undefined) {
				await show(way);
			}
		}),
		vscode.languages.registerCodeActionsProvider({ "scheme": root.scheme }, {
			"provideCodeActions": (document, range) => {
				const path = relative(document.uri);

				return path === undefined
					? []
					: waysAt(path, document.offsetAt(range.start)).map((way) => {
							const action = new vscode.CodeAction(`What ${way.facet} ${way.id} reaches`, vscode.CodeActionKind.QuickFix);

							action.command = {
								"title": action.title,
								"command": "history.reach.show",
								"arguments": [way.key]
							};

							return action;
						});
			}
		}, {
			"providedCodeActionKinds": [vscode.CodeActionKind.QuickFix]
		})
	);

	return {
		"read": (features, graph) => {
			program = { "features": features, "graph": graph };
		}
	};
}
