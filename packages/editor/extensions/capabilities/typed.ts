import { isEntry } from "@brianjenkins94/util/env";

// TypeScript's module, its checker, and a node of its tree: whichever TypeScript holds the file.
// eslint-disable-next-line ts/no-explicit-any
type Ts = any;
// eslint-disable-next-line ts/no-explicit-any
type Checker = any;
// eslint-disable-next-line ts/no-explicit-any
type TsNode = any;

// The type of the expression that starts at `start`: the outermost node starting there, so a finding anchored at `fetch`
// gives the call's result (`Promise<Response>`), not the bare function's type. Undefined where it can't say.
export function typeAtStart(ts: Ts, checker: Checker, sourceFile: TsNode, start: number): string | undefined {
	let found: TsNode;

	(function visit(node: TsNode): void {
		if (start >= node.getStart(sourceFile) && start < node.getEnd()) {
			found = node;
			node.forEachChild(visit);
		}
	})(sourceFile);

	// (up to the expression, not the statement it is: `greet(name);` is the call's type, not the statement's)
	while (found !== undefined && found.parent !== undefined && !ts.isExpressionStatement(found.parent) && found.parent.getStart(sourceFile) === found.getStart(sourceFile) && found.parent.getEnd() >= found.getEnd()) {
		found = found.parent;
	}

	try {
		return found === undefined
			? undefined
			: checker.typeToString(checker.getTypeAtLocation(found), found, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.WriteArrayAsGenericType);
	} catch {
		return undefined;
	}
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	// (a classic, in-process TypeScript, as a TypeScript server is)
	const ts: typeof import("typescript") = (await import("typescript")).default;
	const text = [
		"// Fetch the user",
		"const user = await fetch(\"https://example.com/u\").then((r) => r.json() as Promise<{ name?: string }>);",
		"const name = user.name ?? \"anon\";",
		"export async function greet(who: string): Promise<string> { return \"hi \" + who; }",
		"greet(name);"
	].join("\n");
	const options = {
		"target": ts.ScriptTarget.ESNext,
		"module": ts.ModuleKind.ESNext,
		"lib": ["lib.esnext.d.ts", "lib.dom.d.ts"],
		"strict": true
	};
	const host = ts.createCompilerHost(options);
	const original = host.getSourceFile.bind(host);

	host.getSourceFile = (name, target, ...rest) => (name === "/r/app.ts"
		? ts.createSourceFile(name, text, target, true)
		: original.call(host, name, target, ...rest));

	const program = ts.createProgram(["/r/app.ts"], options, host);
	const checker = program.getTypeChecker();
	const sourceFile = program.getSourceFile("/r/app.ts");

	// A finding's type: the call's result, not the function's.
	assert.equal(typeAtStart(ts, checker, sourceFile, text.indexOf("greet(name)")), "Promise<string>");
}
