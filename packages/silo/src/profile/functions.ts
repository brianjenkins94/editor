// Each function of a file's, by the names it's in (check.reached): a name stays through an edit, which an offset doesn't. A
// callback with no name is its function's, and what runs as the module loads is the module's. (the editor names a run's the same way, with its own copy of the compiler)
export function functionsOf(ts: typeof import("typescript"), file: string, text: string): (line: number, column: number) => string {
	const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

	function nameOf(node: import("typescript").Node): string | undefined {
		if (ts.isClassLike(node) || ts.isFunctionLike(node)) {
			const { parent } = node;
			const name = ts.isConstructorDeclaration(node)
				? undefined
				: node.name ?? (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent)
					? parent.name
					: undefined);

			return ts.isConstructorDeclaration(node)
				? "constructor"
				: name?.getText(source);
		}

		return undefined;
	}

	return function(line, column) {
		const lines = source.getLineStarts();
		const at = Math.min((lines[line] ?? 0) + column, text.length);
		const names: string[] = [];

		(function visit(node: import("typescript").Node): void {
			const name = nameOf(node);

			if (name !== undefined) {
				names.push(name);
			}

			ts.forEachChild(node, function(child) {
				if (child.pos <= at && at < child.end) {
					visit(child);

					return true;
				}

				return false;
			});
		})(source);

		return names.length === 0
			? "(module)"
			: names.join(".");
	};
}
