import type { Decision, Feature, Model } from "@brianjenkins94/backlog";
import type { Logger } from "@brianjenkins94/util/logger";
import type { Node } from "./markdown";
import * as path from "node:path";
import { isEntry } from "@brianjenkins94/util/env";
import * as fs from "@brianjenkins94/util/fs";
import { log } from "@brianjenkins94/util/logger";

// What's read on hover, its text in Markdown.
export interface Entry { "title": string; "text": string }

export interface Linked { "tree": Node; "records": Record<string, Entry> }

type Keyword = Pick<Node, "names" | "ref">;

const FILE = /(?:[\w@.-]+\/)+[\w@.-]*|[\w-][\w.-]*\.[a-z]{2,5}\b/u;

const paragraphs = (text: string[] | string = []) => [text].flat().join("\n\n");

function entryOf(model: Model, id: string): Entry | undefined {
	const feature: Feature = model.features[id] ?? model.archive.features[id];
	const decision: Decision = model.decisions[id] ?? model.archive.decisions[id];

	if (feature !== undefined) {
		return {
			"title": feature.title,
			"text": [
				paragraphs(feature.why),
				...(feature["questions"] ?? []).map((question) => "**Still to decide:** " + question.text)
			].join("\n\n")
		};
	}

	return decision === undefined
		? undefined
		: {
				"title": decision.title,
				"text": [
					paragraphs(decision["decision"]),
					...Object.entries({
						"Context": decision["context"],
						"Consequences": decision["consequences"]
					}).filter(([, text]) => text !== undefined).map(([label, text]) => `**${label}:** ${paragraphs(text)}`)
				].join("\n\n")
			};
}

// A feature's title names it in prose. One that's a single word has to be written as a name ("silo", "CI") or be its
// package's ("Theme" owns packages/theme/), as "Commit" and "Rules" are everyday words.
function namesOf(model: Model) {
	return new Map(Object.entries(model.features).filter(function([, { title, ...feature }]) {
		return /\s|^[^A-Z]+$|^[A-Z]+$/u.test(title) || (feature["owns"] ?? []).includes(`packages/${title.toLowerCase()}/`);
	}).map(([id, { title }]) => [
		title.toLowerCase(),
		id
	]));
}

function linker(model: Model, ownersOf: (model: Model, path: string) => string[]) {
	const { decision, feature } = model.config.prefixes;
	const names = namesOf(model);
	const byName = Object.groupBy(model.tracked, (file) => path.basename(file));
	const found = new RegExp([
		`(?<id>\\b(?:${decision}|${feature})-\\d+\\b)`,
		`(?<file>${FILE.source})`,
		`(?<name>(?<![\\w-])(?:${[
			...names.keys()
		].toSorted((one, other) => other.length - one.length).map((name) => RegExp.escape(name)).join("|")})(?![\\w-]))`
	].join("|"), "giu");

	function ownedBy(entry: string, kind: Node["names"]): Keyword | undefined {
		const [owner] = ownersOf(model, entry);

		return owner === undefined
			? undefined
			: { "names": kind, "ref": owner };
	}

	function recordOf(id: string): Keyword | undefined {
		return entryOf(model, id) === undefined
			? undefined
			: {
					"names": id.startsWith(decision + "-")
						? "decision"
						: "feature",
					"ref": id
				};
	}

	// (a file named without its folder is whichever one is called that, when only one is)
	function fileOf(named: string): Keyword | undefined {
		const file = named.replace(/^\.\//u, "").replace(/(?::\d+)+$/u, "");
		const record = /^\.backlog\/.*\/(\w+-\d+) - /u.exec(file);

		if (record !== null) {
			return recordOf(record[1]);
		}

		if (file.includes("/")) {
			return ownedBy(file, "file") ?? ownedBy(file + "/", "file");
		}

		return byName[file]?.length === 1
			? ownedBy(byName[file][0], "file")
			: undefined;
	}

	function keywordOf(code: string) {
		return recordOf(code) ?? ownedBy("npm:" + code.replace(/^npm:/u, ""), "package") ?? fileOf(code) ?? recordOf(names.get(code.toLowerCase()));
	}

	function inText(text: string): Node[] {
		const nodes: Node[] = [];
		let at = 0;

		for (const { "0": word, groups, index } of text.matchAll(found)) {
			const keyword = recordOf(groups["id"] ?? names.get(word.toLowerCase())) ?? fileOf(word);

			if (keyword !== undefined) {
				nodes.push({
					"type": "text",
					"value": text.slice(at, index)
				}, {
					"type": "keyword",
					...keyword,
					"children": [
						{ "type": "text", "value": word }
					]
				});
				at = index + word.length;
			}
		}

		return [
			...nodes,
			{
				"type": "text",
				"value": text.slice(at)
			}
		].filter((node) => node["value"] !== "");
	}

	return function link(node: Node): Node[] {
		if (node.type === "text") {
			return inText(node.value);
		}

		const keyword = node.type === "inlineCode"
			? keywordOf(node.value)
			: fileOf((node["url"] ?? "").replaceAll("%20", " "));

		if (keyword !== undefined) {
			return [
				{
					"type": "keyword",
					...keyword,
					"children": [node]
				}
			];
		}

		return [
			node.children === undefined || node.type === "code"
				? node
				: {
						...node,
						"children": node.children.flatMap(link)
					}
		];
	};
}

function refsIn(node: Node): string[] {
	return [
		...node.type === "keyword"
			? [node.ref]
			: [],
		...(node.children ?? []).flatMap(refsIn)
	];
}

// Finds what a reply names that the backlog in `root` has a record of.
export async function keywords(root: string, parent: Logger = log): Promise<(tree: Node) => Linked> {
	using span = parent.span("debug-mcp.reader.keywords.load");

	if (!fs.existsSync(path.join(root, ".backlog", "config.json"))) {
		return (tree) => ({ "tree": tree, "records": {} });
	}

	// (here, so a debug-mcp installed without backlog still starts)
	const { load, ownersOf } = await import("@brianjenkins94/backlog");
	const model = await load(root, {}, span);
	const link = linker(model, ownersOf);

	return function(tree) {
		const [linked] = link(tree);

		return {
			"tree": linked,
			"records": Object.fromEntries(refsIn(linked).map((id) => [
				id,
				entryOf(model, id)
			]))
		};
	};
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { nested, withRepo } = await import("@brianjenkins94/backlog/repo");
	const { parse, textOf } = await import("./markdown");

	await withRepo({
		...nested,
		".backlog/features/F-3 - Commit.json": {
			"title": "Commit",
			"why": "Commit from the editor.",
			"owns": ["npm:isomorphic-git"]
		},
		"package.json": {
			"dependencies": { "isomorphic-git": "latest" }
		},
		"src/find/index.ts": "",
		"src/find/selection.ts": "",
		"src/index.ts": ""
	}, async function(repo) {
		const link = await keywords(repo);

		function found(reply: string) {
			return (function within(node: Node): string[][] {
				return node.type === "keyword"
					? [
							[
								textOf([node]),
								node.names,
								node.ref
							]
						]
					: (node.children ?? []).flatMap(within);
			})(link(parse(reply)).tree);
		}

		// A record is found by its id or title, and a file or package by the feature that owns it.
		assert.deepEqual(found("D-1 is why find and replace keeps `selection.ts`, [the panel](src/find/panel.ts:12) and `isomorphic-git`."), [
			["D-1", "decision", "D-1"],
			["find and replace", "feature", "F-1"],
			["selection.ts", "file", "F-2"],
			["the panel", "file", "F-1"],
			["isomorphic-git", "package", "F-3"]
		]);

		// An everyday word isn't a title, a name two files have is neither's, and an id has to be a record's.
		assert.deepEqual(found("Commit `index.ts`, as F-9 says."), []);

		assert.deepEqual(link(parse("See F-1.")).records, {
			"F-1": {
				"title": "Find and replace",
				"text": "Search and replace across open files and the workspace.\n\n**Still to decide:** Is replace-all one undo step or one per file?"
			}
		});
	});
}
