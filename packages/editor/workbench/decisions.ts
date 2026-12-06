import type { Model } from "@brianjenkins94/backlog";
import type { Hub } from "@brianjenkins94/hub";
import type * as vscodeApi from "vscode";
import type { BacklogReader } from "./backlog";
import * as path from "node:path";
import { ownersOf } from "@brianjenkins94/backlog";
import { serve } from "@brianjenkins94/hub";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";

const MOST_DOC_LINES = 50;

const SCHEME = "editor-decisions";

// What's been decided about a file or a name (F-69): the features whose records hold it, the decisions about them or
// naming it, and the docs' lines naming it.
export interface Decided {
	"target": string;
	"features": { "id": string; "title": string; "how": string[]; "archived"?: true; "parked"?: true; "went"?: string }[];
	"decisions": { "id": string; "title": string; "decision": string; "features": string[]; "archived"?: true }[];
	"docs": { "doc": string; "line": number; "heading": string; "text": string }[];
	"counts": { "docs": number };
}

function textOf(value: string | string[] | undefined): string {
	return Array.isArray(value)
		? value.join("\n")
		: value ?? "";
}

const covers = (entry: string, file: string): boolean => entry === file || (entry.endsWith("/") && file.startsWith(entry));

function docLines(root: string, model: Model, target: string): Decided["docs"] {
	return model.tracked.filter((file) => file.endsWith(".md") && !file.startsWith(".backlog/") && !file.startsWith(".silo/")).flatMap(function(doc) {
		let heading = "";

		return fs.readFileSync(path.join(root, doc)).split("\n").flatMap(function(text, index) {
			if (text.startsWith("#")) {
				heading = text.replace(/^#+\s*/u, "");
			}

			return text.includes(target)
				? [
						{
							"doc": doc,
							"line": index + 1,
							"heading": heading,
							"text": text.trim()
						}
					]
				: [];
		});
	});
}

export function decidedAbout(root: string, model: Model, target: string): Decided {
	const owners = ownersOf(model, target);
	const features = [
		...Object.entries(model.features).map(([id, feature]) => ({ "id": id, "feature": feature, "archived": false })),
		...Object.entries(model.archive.features).map(([id, feature]) => ({ "id": id, "feature": feature, "archived": true }))
	].flatMap(function({ id, feature, archived }) {
		const how = [
			...(archived
				? (feature["owns"] ?? []).some((entry) => covers(entry, target))
				: owners.includes(id))
				? ["owns it"]
				: [],
			...(feature["ways"] ?? []).some((way) => way === target || way.endsWith(`|${target}`))
				? ["claims it as a way in"]
				: [],
			...id === target
				? ["is it"]
				: [],
			...[
				feature.title,
				textOf(feature.why)
			].some((text) => text.includes(target))
				? ["names it"]
				: []
		];

		return how.length === 0
			? []
			: [
					{
						"id": id,
						"title": feature.title,
						"how": how,
						...archived
							? { "archived": true as const }
							: {},
						...feature["parked"] === true
							? { "parked": true as const }
							: {},
						...feature["went"] === undefined
							? {}
							: { "went": feature["went"] }
					}
				];
	});
	const related = new Set(features.filter((feature) => !feature.how.every((how) => how === "names it")).map((feature) => feature.id));
	const decisions = [
		...Object.entries(model.decisions).map(([id, decision]) => ({ "id": id, "decision": decision, "archived": false })),
		...Object.entries(model.archive.decisions).map(([id, decision]) => ({ "id": id, "decision": decision, "archived": true }))
	].filter(({ decision }) => (decision["features"] ?? []).some((feature) => related.has(feature)) || [
		decision.title,
		textOf(decision["context"]),
		textOf(decision["decision"]),
		textOf(decision["consequences"]),
		textOf(decision["alternatives"])
	].some((text) => text.includes(target))).map(({ id, decision, archived }) => ({
		"id": id,
		"title": decision.title,
		"decision": textOf(decision["decision"]),
		"features": decision["features"] ?? [],
		...archived
			? { "archived": true as const }
			: {}
	}));
	const docs = docLines(root, model, target);

	return {
		"target": target,
		"features": features,
		"decisions": decisions,
		"docs": docs.slice(0, MOST_DOC_LINES),
		"counts": { "docs": docs.length }
	};
}

export function markdownOf(decided: Decided): string {
	const features = decided.features.map((feature) => `- **${feature.id}** ${feature.title}: ${feature.how.join(", ")}${feature.archived === true
		? ` (removed${feature.went === undefined
			? ""
			: `: ${feature.went}`})`
		: ""}${feature.parked === true
		? " (parked)"
		: ""}`);
	const decisions = decided.decisions.map((decision) => `- **${decision.id}** ${decision.title}${decision.features.length === 0
		? ""
		: ` (${decision.features.join(", ")})`}${decision.archived === true
		? " (superseded)"
		: ""}: ${decision.decision}`);
	const docs = decided.docs.map((doc) => `- ${doc.doc}:${String(doc.line)}${doc.heading === ""
		? ""
		: ` (*${doc.heading}*)`}: ${doc.text}`);
	const more = decided.counts.docs - decided.docs.length;

	return [
		`# What's been decided about ${decided.target}`,
		"",
		"## Features",
		"",
		...features.length === 0
			? ["No record holds it."]
			: features,
		"",
		"## Decisions",
		"",
		...decisions.length === 0
			? ["No decision is about it."]
			: decisions,
		"",
		"## The docs",
		"",
		...docs.length === 0
			? ["No line names it."]
			: docs,
		...more > 0
			? [`- …and ${String(more)} more`]
			: [],
		""
	].join("\n");
}

// Backlog: What's Been Decided About… (F-69), and `decisions.for` for an agent's decisions_for.
export function installDecisions(vscode: typeof vscodeApi, hub: Hub, reader: BacklogReader): void {
	async function decide(target: string): Promise<Decided> {
		const backlog = await reader.read();

		if (backlog.model === undefined) {
			throw new Error(`The records couldn't be read: ${backlog.failed ?? ""}`);
		}

		const relative = target.startsWith(`${backlog.root}/`)
			? target.slice(backlog.root.length + 1)
			: target.replace(/^\.\//u, "");

		return decidedAbout(backlog.root, backlog.model, relative);
	}

	serve(hub, "decisions.for", async function(args) {
		const { target } = (args ?? {}) as { "target"?: unknown };

		if (typeof target !== "string" || target.trim() === "") {
			throw new TypeError("decisions.for takes { target }: a file's path, or a name (an identifier, a command, a hub request, a feature).");
		}

		return decide(target.trim());
	});

	const shown = new Map<string, string>();
	const changed = new vscode.EventEmitter<vscodeApi.Uri>();

	vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
		"onDidChange": changed.event,
		"provideTextDocumentContent": (uri) => shown.get(uri.toString()) ?? ""
	});

	vscode.commands.registerCommand("editor.decisions.show", async function(given?: unknown) {
		const front = vscode.window.activeTextEditor?.document.uri;
		const target = typeof given === "string" && given.trim() !== ""
			? given
			: await vscode.window.showInputBox({
					"title": "What's Been Decided About…",
					"prompt": "A file's path, or a name: an identifier, a command, a hub request, a feature",
					"value": front?.scheme === "file"
						? vscode.workspace.asRelativePath(front, false)
						: ""
				});

		if (target === undefined || target.trim() === "") {
			return;
		}

		const decided = await vscode.window.withProgress({ "location": vscode.ProgressLocation.Window, "title": `What's been decided about ${target.trim()}` }, async () => decide(target.trim()));
		const uri = vscode.Uri.from({ "scheme": SCHEME, "path": `/${decided.target}.md` });

		shown.set(uri.toString(), markdownOf(decided));
		changed.fire(uri);

		const document = await vscode.languages.setTextDocumentLanguage(await vscode.workspace.openTextDocument(uri), "markdown");

		await vscode.window.showTextDocument(document, { "viewColumn": vscode.ViewColumn.Beside, "preview": true });
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { execFileSync } = await import("node:child_process");
	const { load } = await import("@brianjenkins94/backlog");

	const json = (value: unknown): string => JSON.stringify(value, undefined, 2) + "\n";
	const root = await fs.mkdtemp(path.join(fs.tmpdir(), "decisions-"));

	try {
		for (const [file, text] of Object.entries({
			".backlog/config.json": json({
				"prefixes": { "decision": "D", "feature": "F" }
			}),
			".backlog/features/F-1 - Find.json": json({
				"title": "Find",
				"why": "Finds text in the open file.",
				"owns": ["src/find/"],
				"ways": ["command|find.open"]
			}),
			".backlog/features/F-2 - Replace.json": json({
				"title": "Replace",
				"why": "Replaces what src/find/index.ts finds.",
				"owns": ["src/replace.ts"]
			}),
			".backlog/archive/features/F-3 - Regex.json": json({
				"title": "Regex",
				"why": "Found by pattern.",
				"owns": ["src/find/regex.ts"],
				"went": "Find takes a pattern itself."
			}),
			".backlog/decisions/D-1 - Find-is-per-file.json": json({
				"title": "Find is per file",
				"features": ["F-1"],
				"decision": "Find searches the open file, not the workspace."
			}),
			"README.md": "# Find\n\nfind.open opens Find.\n",
			"src/find/index.ts": "export {};\n",
			"src/replace.ts": "export {};\n"
		})) {
			fs.mkdirSync(path.dirname(path.join(root, file)), { "recursive": true });
			fs.writeFileSync(path.join(root, file), text);
		}

		execFileSync("git", ["init", "--quiet"], { "cwd": root });
		execFileSync("git", ["add", "--all"], { "cwd": root });

		const model = await load(root);

		// A file: the feature owning it, a feature naming it, a removed one that owned where it is, and the decisions
		// about the one owning it.
		const file = decidedAbout(root, model, "src/find/index.ts");

		assert.deepEqual(file.features.map((feature) => [feature.id, feature.how]), [
			[
				"F-1",
				["owns it"]
			],
			[
				"F-2",
				["names it"]
			]
		]);
		assert.deepEqual(file.decisions.map((decision) => decision.id), ["D-1"]);

		assert.deepEqual(decidedAbout(root, model, "src/find/regex.ts").features.map((feature) => [feature.id, feature.archived, feature.went]), [
			["F-1", undefined, undefined],
			["F-3", true, "Find takes a pattern itself."]
		]);

		// A way in: the feature claiming it, its decisions, and the docs' lines naming it under their heading.
		const way = decidedAbout(root, model, "find.open");

		assert.deepEqual(way.features.map((feature) => [feature.id, feature.how]), [
			[
				"F-1",
				["claims it as a way in"]
			]
		]);
		assert.deepEqual(way.decisions.map((decision) => decision.id), ["D-1"]);
		assert.deepEqual(way.docs, [
			{
				"doc": "README.md",
				"line": 3,
				"heading": "Find",
				"text": "find.open opens Find."
			}
		]);
		assert.match(markdownOf(way), /- \*\*F-1\*\* Find: claims it as a way in\n/u);
	} finally {
		await fs.rm(root, { "recursive": true, "force": true });
	}
}
