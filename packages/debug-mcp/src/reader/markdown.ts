import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmTable } from "micromark-extension-gfm-table";

// What the parser found (https://github.com/syntax-tree/mdast), with the Markdown around each node's children in place of
// where it was. A "sentence" is marks.ts's own, and its `ref` is its mark's. A "keyword" is keywords.ts's: `names` is the
// kind of thing it is, and its `ref` is its record's.
export interface Node {
	"type": string;
	"children"?: Node[];
	"value"?: string;
	"alt"?: string;
	"url"?: string;
	"ordered"?: boolean;
	"start"?: number;
	"ref"?: string;
	"names"?: "decision" | "feature" | "file" | "package";
	"open"?: string;
	"close"?: string;
}

interface Placed extends Node {
	"children"?: Placed[];
	"position": { "start": { "offset": number }; "end": { "offset": number } };
}

export function parse(source: string): Node {
	return (function unplace({ "position": { start, end }, ...node }: Placed): Node {
		const inside = node.children?.length > 0
			? [node.children[0].position.start.offset, node.children.at(-1).position.end.offset]
			: [end.offset, end.offset];

		return {
			...node,
			"open": source.slice(start.offset, inside[0]),
			"close": source.slice(inside[1], end.offset),
			...node.children === undefined
				? {}
				: {
						"children": node.children.map(unplace)
					}
		};
	})(fromMarkdown(source, {
		"extensions": [
			gfmTable()
		],
		"mdastExtensions": [
			gfmTableFromMarkdown()
		]
	}) as Placed);
}

// The text a person reads, with its code as `codeAs` gives it.
export function textOf(nodes: Node[], codeAs = (code: string) => code): string {
	return nodes.map(function(node) {
		if (node.children !== undefined) {
			return textOf(node.children, codeAs);
		}

		if (node.type === "break") {
			return "\n";
		}

		return node.type === "inlineCode"
			? codeAs(node.value)
			: node.value ?? node.alt ?? "";
	}).join("");
}

// The nodes that hold a range of their text. Bold or a link that's only partly in it is cut to what is.
export function sliceOf(nodes: Node[], from: number, to: number): Node[] {
	let at = 0;

	return nodes.flatMap(function(node) {
		const start = at;

		at += textOf([node]).length;

		if (at <= from || start >= to) {
			return [];
		}

		if (node.children !== undefined) {
			return [
				{
					...node,
					"children": sliceOf(node.children, from - start, to - start)
				}
			];
		}

		return node.type === "text"
			? [
					{
						...node,
						"value": node.value.slice(Math.max(0, from - start), to - start)
					}
				]
			: [node];
	});
}

export function markdownOf(nodes: Node[]): string {
	return nodes.map(function(node) {
		if (node.type === "text") {
			return node.value;
		}

		return node.open + markdownOf(node.children ?? []) + node.close;
	}).join("");
}
