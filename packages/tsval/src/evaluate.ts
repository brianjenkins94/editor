import ts from "typescript";

// (what an expression asked of a stopped program is said to be in: no file, so nothing is kept of it)
export const ASKED = "<asked>";

const parsed = new Map<string, ts.Expression>();

// The expression `text` is, parsed once: a breakpoint's condition is asked each time the program reaches it.
export function expressionOf(text: string): ts.Expression {
	let expression = parsed.get(text);

	if (expression === undefined) {
		// (in parentheses, so an object literal isn't a block; on a line of its own, so a comment ends)
		const sourceFile = ts.createSourceFile(ASKED, `(${text}\n)`, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
		const [wrong] = (sourceFile as unknown as { "parseDiagnostics": ts.Diagnostic[] }).parseDiagnostics;
		const [statement] = sourceFile.statements;

		if (wrong !== undefined || sourceFile.statements.length !== 1 || !ts.isExpressionStatement(statement)) {
			throw new SyntaxError(wrong === undefined || text.trim() === ""
				? "An expression expected."
				: ts.flattenDiagnosticMessageText(wrong.messageText, "\n"));
		}

		({ expression } = statement);
		parsed.set(text, expression);
	}

	return expression;
}
