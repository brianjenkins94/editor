import { isEntry } from "@brianjenkins94/util/env";
import ts from "typescript";

// What TypeScript adds to a class's member or a parameter, and JavaScript hasn't.
const TYPESCRIPTS = new Set([ts.SyntaxKind.AbstractKeyword, ts.SyntaxKind.DeclareKeyword, ts.SyntaxKind.OverrideKeyword, ts.SyntaxKind.PrivateKeyword, ts.SyntaxKind.ProtectedKeyword, ts.SyntaxKind.PublicKeyword, ts.SyntaxKind.ReadonlyKeyword]);

// The fields a node may have, whichever kind it is.
interface Typed { "type"?: ts.TypeNode; "typeParameters"?: ts.NodeArray<ts.Node>; "typeArguments"?: ts.NodeArray<ts.Node>; "modifiers"?: ts.NodeArray<ts.Node>; "questionToken"?: ts.Node; "exclamationToken"?: ts.Node; "expression"?: ts.Node; "body"?: ts.Node }

// Whether nothing of it runs: a type, or a declaration without what it declares.
function isOnlyTypes(node: ts.Node): boolean {
	return ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isIndexSignatureDeclaration(node)
		|| (ts.isHeritageClause(node) && node.token === ts.SyntaxKind.ImplementsKeyword)
		|| ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) || ts.isAccessor(node)) && node.body === undefined)
		|| ((node as Typed).modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword) ?? false)
		|| (ts.isPropertyDeclaration(node) && (node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AbstractKeyword) ?? false));
}

// A node's text as Node runs it, its types taken out and spaces left where they were, so each line and column holds.
// What isn't only taken out, an enum or a parameter property, stays as it's written: Node refuses those.
export function erased(root: ts.Node): string {
	const source = root.getSourceFile();
	const { text } = source;
	const from = root.getStart(source);
	const types: [number, number][] = [];

	function visit(node: ts.Node) {
		const { type, typeParameters, typeArguments, modifiers, questionToken, exclamationToken, expression } = node as Typed;

		if (node !== root && isOnlyTypes(node)) {
			types.push([node.getStart(source), node.end]);

			return;
		}

		if (ts.isParameter(node) && node.name.getText(source) === "this") {
			types.push([node.getStart(source), text[node.end] === "," ? node.end + 1 : node.end]);

			return;
		}

		if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)) {
			types.push([node.expression.end, node.end]);
		} else if (ts.isTypeAssertionExpression(node)) {
			types.push([node.getStart(source), node.expression.getStart(source)]);
		} else {
			// (from its colon)
			if (type !== undefined) {
				types.push([type.pos - 1, type.end]);
			}

			for (const token of [questionToken, exclamationToken, ...modifiers ?? []]) {
				// (a conditional expression's ? is JavaScript's)
				if (token !== undefined && (token === exclamationToken || (token === questionToken && !ts.isConditionalExpression(node)) || TYPESCRIPTS.has(token.kind))) {
					types.push([token.getStart(source), token.end]);
				}
			}

			for (const list of [typeParameters, typeArguments]) {
				if (list !== undefined) {
					types.push([list.pos - 1, text.indexOf(">", list.end) + 1]);
				}
			}
		}

		if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node) || ts.isTypeAssertionExpression(node)) {
			visit(expression);
		} else {
			ts.forEachChild(node, (child) => {
				if (!ts.isTypeNode(child) || ts.isExpressionWithTypeArguments(child)) {
					visit(child);
				}
			});
		}
	}

	visit(root);

	let out = "";
	let at = from;

	for (const [start, end] of types.toSorted(([one], [other]) => one - other)) {
		out += text.slice(at, start) + text.slice(Math.max(at, start), end).replaceAll(/\S/gu, " ");
		at = Math.max(at, end);
	}

	return out + text.slice(at, root.end);
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const source = ts.createSourceFile("said.ts", [
		"function said<Of extends { \"n\": number }>(this: void, all: Of[], more?: Map<string, number[]>): string {",
		"\tinterface Each { \"n\": number }",
		"\ttype Text = string;",
		"\tclass Kept<T> implements Iterable<T> {",
		"\t\tdeclare private never: string;",
		"\t\tprivate readonly kept: T[] = [];",
		"\t\tpublic last?: T;",
		"\t\tpublic add(one: T): this;",
		"\t\tpublic add(one: T): this { this.kept.push(one); this.last = one; return this; }",
		"\t\tpublic [Symbol.iterator](): Iterator<T> { return this.kept[Symbol.iterator](); }",
		"\t}",
		"\tconst kept = new Kept<number>().add(all[0]!.n).add((<Each>all[1]).n);",
		"\tlet counted: number | undefined = more?.get<string>(\"a\" as Text)?.length;",
		"\tcounted ??= [...kept].reduce<number>((sum: number, n): number => sum + n, 0) satisfies number;",
		"\treturn kept.last! > 1 ? String(counted as number) + \" said\" : \"none\";",
		"}"
	].join("\n"), ts.ScriptTarget.ESNext, true);
	const text = erased(source.statements[0]);

	// (it's JavaScript, and does what it did; and each thing in it is where it was)
	const { "default": said } = await import("data:text/javascript," + encodeURIComponent("export default " + text)) as { "default": (all: { "n": number }[]) => string };

	assert.equal(said([{ "n": 2 }, { "n": 3 }]), "5 said");
	assert.equal(text.length, source.text.length);
	assert.equal(text.indexOf("reduce"), source.text.indexOf("reduce"));
}
