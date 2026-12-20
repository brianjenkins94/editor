/**
 * Instrumenting a workspace module for coverage (packages/editor/RUNTIME-EVIDENCE.md, the third slice): a TypeScript
 * `before` transformer for the dev server's compile. It sees the original source's syntax tree, so every range it
 * records is in the original file's lines and characters, and the source map the compile emits stays right.
 *
 * It counts the statements tsval counts (packages/tsval/src/machine.ts's `counted`), so a page's lines and a tsval
 * run's mean the same: before each statement, `__ev.s(site)`, where `__ev` is what the page runtime hands back for the
 * module's file and version (packages/editor/shared/evidence-runtime.ts's `preludeOf`, from `sites`).
 *
 * A recorded stop (F-60: a breakpoint in a page): before the first statement starting where each of `stops`' lines stops (`stopLine`),
 * `__ev.p(range, scope, self, where)` — its range written in (not a site: the page keeps a version's table, and a
 * breakpoint changes no source), what's in scope read by a closure (`() => ({ a, b })`: the parameters of the functions
 * around it, its imports, and what's declared before it in the blocks around it, so nothing is read before it's set),
 * `this` by another (`() => this`, called carefully: before `super()` it throws), and the functions it sits in by name
 * (`App › onClick`).
 */
import ts from "typescript";

/** A counted statement in the module: its range in the original source (0-based line and character). */
export interface Site { "kind": "statement"; "start": [number, number]; "end": [number, number] }

/** The name the instrumented module calls the runtime by. */
const EV = "__ev";

/** At most this many names a recorded stop reads, innermost first. */
const MAX_SCOPE = 40;

/** A statement tsval counts: a real one (not a declaration), not ambient; and `export default <expression>`, which
 *  runs as one (a module of only that, a terminal command's definition, would otherwise have nothing counted, and
 *  look to coverage as if it never loaded). */
const counted = (node: ts.Node): node is ts.Statement => (node.kind >= ts.SyntaxKind.FirstStatement && node.kind <= ts.SyntaxKind.LastStatement && !(ts.isVariableStatement(node) && node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword))) || (ts.isExportAssignment(node) && !ts.isIdentifier(node.expression));

// The line (from 1) a breakpoint on `line` stops at: its own, if a statement starts there, or else the next one's in the
// same function, as a function's opening line has none of its own. Undefined where there's none, as on its last.
export function stopLine(sourceFile: ts.SourceFile, line: number): number | undefined {
	const starts = sourceFile.getLineStarts();

	if (line < 1 || line > starts.length) {
		return undefined;
	}

	const from = starts[line - 1];
	const last = from + Math.max(0, sourceFile.text.slice(from, sourceFile.getLineEndOfPosition(from)).trimEnd().length - 1);
	const lineOf = (node: ts.Node): number => sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
	let within: ts.Node = sourceFile;
	let own = false;

	(function look(node: ts.Node): void {
		own ||= counted(node) && lineOf(node) === line;

		if (hasBody(node) && node.getStart(sourceFile) <= last && last < node.getEnd()) {
			within = node;
		}

		node.forEachChild(look);
	})(sourceFile);

	if (own) {
		return line;
	}

	return (function next(node: ts.Node): number | undefined {
		if (counted(node) && lineOf(node) > line) {
			return lineOf(node);
		}

		return node !== within && hasBody(node)
			? undefined
			: node.forEachChild(next);
	})(within);
}

/** A transformer that instruments one module, and the module's sites once it has run. */
export function instrument(stops: ReadonlySet<number> = new Set()): { "before": ts.TransformerFactory<ts.SourceFile>; "sites": () => Site[] } {
	const sites: Site[] = [];

	const before: ts.TransformerFactory<ts.SourceFile> = (context) => (sourceFile) => {
		const { factory } = context;
		// Each original node's parent (the compile may not have set them): what a stop reads of its scope walks up.
		const parents = new Map<ts.Node, ts.Node>();

		if (stops.size > 0) {
			(function link(node: ts.Node): void {
				node.forEachChild(function(child) {
					parents.set(child, node);
					link(child);
				});
			})(sourceFile);
		}

		const stopped = new Set([...stops].map((line) => stopLine(sourceFile, line)));

		/** The lines (1-based) whose stop is placed: the first statement starting on each. */
		const placed = new Set<number>();

		function position(offset: number): [number, number] {
			const { line, character } = sourceFile.getLineAndCharacterOfPosition(offset);

			return [line, character];
		}

		/** A recorded stop before `statement`, if one of `stops` stops at its line and none is placed there yet. */
		const stopBefore = (statement: ts.Statement): ts.Statement[] => {
			const start = statement.getStart(sourceFile);
			const line = sourceFile.getLineAndCharacterOfPosition(start).line + 1;

			if (!stopped.has(line) || placed.has(line)) {
				return [];
			}

			placed.add(line);

			const { names, where } = scopeOf(statement, start, parents);
			const range = factory.createArrayLiteralExpression([
				...position(start),
				...position(statement.getEnd())
			].map((each) => factory.createNumericLiteral(each)));
			const scope = factory.createArrowFunction(undefined, undefined, [], undefined, factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken), factory.createParenthesizedExpression(factory.createObjectLiteralExpression(names.map((name) => factory.createShorthandPropertyAssignment(name)))));
			const self = factory.createArrowFunction(undefined, undefined, [], undefined, factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken), factory.createThis());

			return [
				factory.createExpressionStatement(factory.createCallExpression(factory.createPropertyAccessExpression(factory.createIdentifier(EV), "p"), undefined, [
					range,
					scope,
					self,
					factory.createStringLiteral(where)
				]))
			];
		};

		/** `statement`'s counter: `__ev.s(site)`, its site recorded. */
		const counter = (statement: ts.Statement): ts.Statement => {
			sites.push({
				"kind": "statement",
				"start": position(statement.getStart(sourceFile)),
				"end": position(statement.getEnd())
			});

			return factory.createExpressionStatement(factory.createCallExpression(factory.createPropertyAccessExpression(factory.createIdentifier(EV), "s"), undefined, [
				factory.createNumericLiteral(sites.length - 1)
			]));
		};

		/** `statements` with each counted one preceded by its counter (and, on a stop's line, its recorded stop). */
		const counting = (statements: ts.NodeArray<ts.Statement>): ts.Statement[] => statements.flatMap((statement) => [
			...counted(statement)
				? [
						...stopBefore(statement),
						counter(statement)
					]
				: [],
			ts.visitNode(statement, visit) as ts.Statement
		]);

		/** A statement in a place that holds one (an `if`'s arm, a loop's body): counted inside a block of its own. */
		const embedded = (statement: ts.Statement | undefined): ts.Statement | undefined => {
			if (statement === undefined || ts.isBlock(statement) || !counted(statement)) {
				return statement === undefined
					? undefined
					: ts.visitNode(statement, visit) as ts.Statement;
			}

			return factory.createBlock(counting(factory.createNodeArray([statement])), true);
		};

		/** A function's body, counted. */
		const countedBody = (body: ts.ConciseBody): ts.ConciseBody => {
			if (!ts.isBlock(body)) {
				return ts.visitNode(body, visit) as ts.Expression;
			}

			// A prologue ("use strict") stays first.
			const prologue = body.statements.filter((statement, index) => body.statements.slice(0, index + 1).every((each) => ts.isExpressionStatement(each) && ts.isStringLiteral(each.expression)));

			return factory.updateBlock(body, [
				...prologue.map((statement) => ts.visitNode(statement, visit) as ts.Statement),
				...counting(factory.createNodeArray(body.statements.slice(prologue.length)))
			]);
		};

		function visitStatements(node: StatementHolder): ts.Node {
			const statements = counting(node.statements);

			if (ts.isSourceFile(node)) {
				return factory.updateSourceFile(node, statements);
			}

			if (ts.isBlock(node)) {
				return factory.updateBlock(node, statements);
			}

			if (ts.isModuleBlock(node)) {
				return factory.updateModuleBlock(node, statements);
			}

			return ts.isCaseClause(node)
				? factory.updateCaseClause(node, ts.visitNode(node.expression, visit) as ts.Expression, statements)
				: factory.updateDefaultClause(node, statements);
		}

		function visit(node: ts.Node): ts.Node {
			if (holdsStatements(node)) {
				return visitStatements(node);
			}

			if (ts.isIfStatement(node)) {
				return factory.updateIfStatement(node, ts.visitNode(node.expression, visit) as ts.Expression, embedded(node.thenStatement), embedded(node.elseStatement));
			}

			if (holdsStatement(node)) {
				// Their bodies are statements in a place that holds one.
				const body = node.statement;

				return ts.visitEachChild(node, (child) => (child === body
					? embedded(body)
					: visit(child)), context);
			}

			return hasBody(node)
				? visitFunction(node)
				: ts.visitEachChild(node, visit, context);
		}

		/** A function: its parameters' own children (defaults, decorators) visited, and its body counted. */
		function visitFunction(node: FunctionWithBody): ts.Node {
			const body = countedBody(node.body);
			const updated = ts.visitEachChild<FunctionWithBody>(node, (child) => (child === node.body
				? child
				: visit(child)), context);

			return replaceBody(factory, updated, body);
		}

		return ts.visitNode(sourceFile, visit) as ts.SourceFile;
	};

	return {
		"before": before,
		"sites": () => sites
	};
}

type StatementHolder = ts.SourceFile | ts.Block | ts.ModuleBlock | ts.CaseClause | ts.DefaultClause;

type FunctionWithBody = ts.SignatureDeclaration & { "body"?: ts.ConciseBody };

function holdsStatements(node: ts.Node): node is StatementHolder {
	return ts.isSourceFile(node) || ts.isBlock(node) || ts.isModuleBlock(node) || ts.isCaseClause(node) || ts.isDefaultClause(node);
}

// A loop, a label or a `with`: its body is a statement in a place that holds one.
function holdsStatement(node: ts.Node): node is ts.IterationStatement | ts.LabeledStatement | ts.WithStatement {
	return ts.isIterationStatement(node, false) || ts.isLabeledStatement(node) || ts.isWithStatement(node);
}

function hasBody(node: ts.Node): node is FunctionWithBody {
	return ts.isFunctionLike(node) && "body" in node && node.body !== undefined;
}

/** A function passed to a call, named by the call: `addEventListener("click")`, `map`, `setTimeout`. */
function callbackName(call: ts.CallExpression): string {
	let callee = "anonymous";

	if (ts.isPropertyAccessExpression(call.expression)) {
		callee = call.expression.name.text;
	} else if (ts.isIdentifier(call.expression)) {
		callee = call.expression.text;
	}

	const [first] = call.arguments;

	return first !== undefined && ts.isStringLiteral(first)
		? `${callee}(${JSON.stringify(first.text)})`
		: callee;
}

/** The names a binding pattern binds. */
function boundNames(name: ts.BindingName): string[] {
	return ts.isIdentifier(name)
		? [name.text]
		: name.elements.flatMap((element) => (ts.isOmittedExpression(element)
				? []
				: boundNames(element.name)));
}

// What `statements` declare that a stop at `start` among them can read: what's declared before it, the functions (they're
// hoisted) and the imports, in order.
function declaredIn(statements: ts.NodeArray<ts.Statement>, start: number): string[] {
	const names: string[] = [];

	for (const each of statements) {
		const before = each.getEnd() <= start;

		if (ts.isVariableStatement(each) && before && !each.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword)) {
			names.push(...each.declarationList.declarations.flatMap((declaration) => boundNames(declaration.name)));
		} else if (ts.isFunctionDeclaration(each) && each.name !== undefined && each.body !== undefined) {
			names.push(each.name.text); // hoisted
		} else if (ts.isClassDeclaration(each) && each.name !== undefined && before) {
			names.push(each.name.text);
		// eslint-disable-next-line ts/no-deprecated -- `phaseModifier` is only in TypeScript 5.9 on, and the compile may bring an older copy
		} else if (ts.isImportDeclaration(each) && each.importClause !== undefined && !each.importClause.isTypeOnly) {
			names.push(...importedNames(each.importClause));
		}
	}

	return names;
}

// The value names an import clause binds.
function importedNames(clause: ts.ImportClause): string[] {
	const names = clause.name === undefined
		? []
		: [clause.name.text];

	if (clause.namedBindings === undefined) {
		return names;
	}

	if (ts.isNamespaceImport(clause.namedBindings)) {
		return [...names, clause.namedBindings.name.text];
	}

	return [
		...names,
		...clause.namedBindings.elements.filter((element) => !element.isTypeOnly).map((element) => element.name.text)
	];
}

// A function's name: its own, or the variable, property or call it's handed to.
function functionName(fn: ts.SignatureDeclaration, holder: ts.Node | undefined): string {
	const named = (fn as { "name"?: ts.Node }).name;

	if (named !== undefined && (ts.isIdentifier(named) || ts.isPrivateIdentifier(named))) {
		return named.text;
	}

	if (holder !== undefined && (ts.isVariableDeclaration(holder) || ts.isPropertyAssignment(holder)) && ts.isIdentifier(holder.name)) {
		return holder.name.text;
	}

	if (holder !== undefined && ts.isCallExpression(holder)) {
		return callbackName(holder);
	}

	return "anonymous";
}

/** What a recorded stop before `statement` (starting at `start`) reads of its scope, innermost first — the parameters of
 *  the functions around it, the loop and catch variables it's inside, its imports, functions declared in the blocks
 *  around it, and what's declared before it there (nothing read before it's set) — and the functions it's in, by name. */
function scopeOf(statement: ts.Statement, start: number, parents: Map<ts.Node, ts.Node>): { "names": string[]; "where": string } {
	const names: string[] = [];
	const functions: string[] = [];
	const add = (...each: string[]): void => {
		for (const name of each) {
			if (name !== "this" && !names.includes(name) && names.length < MAX_SCOPE) {
				names.push(name);
			}
		}
	};

	for (let node: ts.Node = statement, parent = parents.get(node); parent !== undefined; node = parent, parent = parents.get(node)) {
		if (holdsStatements(parent)) {
			add(...declaredIn(parent.statements, start));
		} else if (ts.isFunctionLike(parent)) {
			add(...parent.parameters.flatMap((parameter) => boundNames(parameter.name)));
			functions.unshift(functionName(parent, parents.get(parent)));
		} else if ((ts.isForStatement(parent) || ts.isForInStatement(parent) || ts.isForOfStatement(parent)) && parent.initializer !== undefined && ts.isVariableDeclarationList(parent.initializer) && node !== parent.initializer) {
			add(...parent.initializer.declarations.flatMap((declaration) => boundNames(declaration.name)));
		} else if (ts.isCatchClause(parent) && parent.variableDeclaration !== undefined) {
			add(...boundNames(parent.variableDeclaration.name));
		}
	}

	return {
		"names": names,
		"where": functions.join(" › ")
	};
}

/** `node` with `body` as its body — made by the compile's own `factory` (the transformer never makes nodes with another,
 *  so it works with whichever copy of TypeScript compiles). */
function replaceBody(factory: ts.NodeFactory, node: ts.SignatureDeclaration & { "body"?: ts.ConciseBody }, body: ts.ConciseBody): ts.Node {
	if (ts.isFunctionDeclaration(node)) {
		return factory.updateFunctionDeclaration(node, node.modifiers, node.asteriskToken, node.name, node.typeParameters, node.parameters, node.type, body as ts.Block);
	}

	if (ts.isFunctionExpression(node)) {
		return factory.updateFunctionExpression(node, node.modifiers, node.asteriskToken, node.name, node.typeParameters, node.parameters, node.type, body as ts.Block);
	}

	if (ts.isArrowFunction(node)) {
		return factory.updateArrowFunction(node, node.modifiers, node.typeParameters, node.parameters, node.type, node.equalsGreaterThanToken, body);
	}

	if (ts.isMethodDeclaration(node)) {
		return factory.updateMethodDeclaration(node, node.modifiers, node.asteriskToken, node.name, node.questionToken, node.typeParameters, node.parameters, node.type, body as ts.Block);
	}

	if (ts.isConstructorDeclaration(node)) {
		return factory.updateConstructorDeclaration(node, node.modifiers, node.parameters, body as ts.Block);
	}

	if (ts.isGetAccessorDeclaration(node)) {
		return factory.updateGetAccessorDeclaration(node, node.modifiers, node.name, node.parameters, node.type, body as ts.Block);
	}

	if (ts.isSetAccessorDeclaration(node)) {
		return factory.updateSetAccessorDeclaration(node, node.modifiers, node.name, node.parameters, body as ts.Block);
	}

	return node;
}
