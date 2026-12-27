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
 *
 * Told to (`values`, F-87), it has each value told too, as tsval tells a program's: what's declared, assigned, passed and
 * returned, and which way each branch went (`__ev.v(place, call, turns, value)`, which gives the value back), with the call
 * it was in (`__evc`, a constant of each function's own, so an async one keeps its) and its turn of each loop there.
 */
import ts from "typescript";

/** A counted statement in the module: its range in the original source (0-based line and character). */
export interface Site { "kind": "statement"; "start": [number, number]; "end": [number, number] }

/** A place a value is told from, and a function whose calls are told: its line (from 0), and its offsets. */
export interface Place { "name": string; "line": number; "at": [number, number]; "kind"?: "bind" | "return" | "branch" }

/** The name the instrumented module calls the runtime by. */
const EV = "__ev";

/** The call a value's in, and, with how deep its loop is, its turns. */
const CALL = "__evc";
const TURNS = "__evt";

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
export function instrument(stops: ReadonlySet<number> = new Set(), values = false): { "before": ts.TransformerFactory<ts.SourceFile>; "sites": () => Site[]; "places": Place[]; "functions": Place[] } {
	const sites: Site[] = [];
	const places: Place[] = [];
	const functions: Place[] = [];

	const before: ts.TransformerFactory<ts.SourceFile> = (context) => (sourceFile) => {
		const { factory } = context;
		// Each original node's parent (the compile may not have set them): what a stop reads of its scope walks up.
		const parents = new Map<ts.Node, ts.Node>();

		if (stops.size > 0 || values) {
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

		// How many loops of its function what's visited is in, and how many the module has.
		let depth = 0;
		let loops = 0;

		const place = (node: ts.Node, name: string): Place => ({
			"name": name,
			"line": position(node.getStart(sourceFile))[0],
			"at": [node.getStart(sourceFile), node.getEnd()]
		});
		const runtime = (name: string, ...given: (ts.Expression | undefined)[]): ts.Expression => factory.createCallExpression(factory.createPropertyAccessExpression(factory.createIdentifier(EV), name), undefined, given.map((each) => each ?? factory.createVoidZero()));
		const constant = (name: string, value: ts.Expression): ts.Statement => factory.createVariableStatement(undefined, factory.createVariableDeclarationList([
			factory.createVariableDeclaration(name, undefined, undefined, value)
		], ts.NodeFlags.Const));
		const turns = (at = depth): ts.Expression | undefined => (at === 0
			? undefined
			: factory.createIdentifier(TURNS + String(at)));

		/** `value`, told as `node`'s. */
		const told = (node: ts.Node, name: string, kind: Place["kind"], value: ts.Expression): ts.Expression => {
			places.push({ ...place(node, name), "kind": kind });

			return runtime("v", factory.createNumericLiteral(places.length - 1), factory.createIdentifier(CALL), turns(), value);
		};

		/** What `declaration` binds, each name told: a parameter, or a loop's own. */
		const bound = (declaration: ts.ParameterDeclaration | ts.VariableDeclaration): ts.Statement[] => boundNames(declaration.name).filter((name) => name !== "this").map((name) => factory.createExpressionStatement(told(declaration, name, "bind", factory.createIdentifier(name))));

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
						counter(statement),
						...labelled(statement).map(counter)
					]
				: [],
			ts.visitNode(statement, visit) as ts.Statement
		]);

		/** The loop a label is on, counted before the label: a counter between them would leave `continue` nothing to go to. */
		const labelled = (statement: ts.Statement): ts.Statement[] => (ts.isLabeledStatement(statement) && (ts.isIterationStatement(statement.statement, false) || ts.isLabeledStatement(statement.statement))
			? [statement.statement, ...labelled(statement.statement)]
			: []);

		/** A statement in a place that holds one (an `if`'s arm, a loop's body): counted inside a block of its own. */
		const embedded = (statement: ts.Statement | undefined): ts.Statement | undefined => {
			if (statement === undefined || ts.isBlock(statement) || !counted(statement)) {
				return statement === undefined
					? undefined
					: ts.visitNode(statement, visit) as ts.Statement;
			}

			return factory.createBlock(counting(factory.createNodeArray([statement])), true);
		};

		/** A loop's body, counted, and told which turn it's in and what the loop binds for it. */
		const turning = (loop: ts.IterationStatement): ts.Statement => {
			if (!values) {
				return embedded(loop.statement);
			}

			const outer = turns();
			const initializer = ts.isForStatement(loop) || ts.isForInStatement(loop) || ts.isForOfStatement(loop)
				? loop.initializer
				: undefined;

			depth += 1;
			loops += 1;

			// (the body in a block of its own: it may declare what the loop binds again)
			const block = factory.createBlock([
				constant(TURNS + String(depth), runtime("t", factory.createIdentifier(CALL), factory.createNumericLiteral(loops - 1), outer)),
				...initializer !== undefined && ts.isVariableDeclarationList(initializer)
					? initializer.declarations.flatMap(bound)
					: [],
				embedded(loop.statement)
			], true);

			depth -= 1;

			return block;
		};

		/** A function's body, counted, and told its call and what it's given. */
		const countedBody = (fn: FunctionWithBody): ts.ConciseBody => {
			const { body } = fn;
			const outer = depth;
			let calling: ts.Statement[] = [];

			if (values) {
				functions.push(place(fn, functionName(fn, parents.get(fn))));
				depth = 0;
				calling = [
					constant(CALL, runtime("c", factory.createNumericLiteral(functions.length - 1))),
					...fn.parameters.flatMap(bound)
				];
			}

			const inside = countedInside(body, calling);

			depth = outer;

			return inside;
		};

		const countedInside = (body: ts.ConciseBody, calling: ts.Statement[]): ts.ConciseBody => {
			if (!ts.isBlock(body)) {
				const value = ts.visitNode(body, visit) as ts.Expression;

				return values
					? factory.createBlock([
							...calling,
							factory.createReturnStatement(told(body, "return", "return", value))
						], true)
					: value;
			}

			// A prologue ("use strict") stays first.
			const prologue = body.statements.filter((statement, index) => body.statements.slice(0, index + 1).every((each) => ts.isExpressionStatement(each) && ts.isStringLiteral(each.expression)));

			return factory.updateBlock(body, [
				...prologue.map((statement) => ts.visitNode(statement, visit) as ts.Statement),
				...calling,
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
				const condition = ts.visitNode(node.expression, visit) as ts.Expression;

				return factory.updateIfStatement(node, values
					? told(node, "if", "branch", condition)
					: condition, embedded(node.thenStatement), embedded(node.elseStatement));
			}

			if (holdsStatement(node) && (!ts.isLabeledStatement(node) || labelled(node).length === 0)) {
				// Their bodies are statements in a place that holds one.
				const body = node.statement;

				return ts.visitEachChild(node, (child) => (child === body
					? ts.isIterationStatement(node, false)
						? turning(node)
						: embedded(body)
					: visit(child)), context);
			}

			if (hasBody(node)) {
				return visitFunction(node);
			}

			return (values
				? visitValue(node)
				: undefined) ?? ts.visitEachChild(node, visit, context);
		}

		/** What makes a value, with it told. */
		function visitValue(node: ts.Node): ts.Node | undefined {
			if (ts.isVariableDeclaration(node) && node.initializer !== undefined && !namesItself(node.initializer)) {
				return factory.updateVariableDeclaration(node, ts.visitNode(node.name, visit) as ts.BindingName, undefined, undefined, told(node, node.name.getText(sourceFile), "bind", ts.visitNode(node.initializer, visit) as ts.Expression));
			}

			if (ts.isReturnStatement(node) && node.expression !== undefined) {
				return factory.updateReturnStatement(node, told(node, "return", "return", ts.visitNode(node.expression, visit) as ts.Expression));
			}

			if (ts.isConditionalExpression(node)) {
				return factory.updateConditionalExpression(node, told(node, "?", "branch", ts.visitNode(node.condition, visit) as ts.Expression), node.questionToken, ts.visitNode(node.whenTrue, visit) as ts.Expression, node.colonToken, ts.visitNode(node.whenFalse, visit) as ts.Expression);
			}

			// (only one that's a statement: what `a = 1` is anywhere else may be a pattern's default)
			if (ts.isExpressionStatement(node)) {
				const { expression } = node;

				if (ts.isBinaryExpression(expression) && expression.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && expression.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
					return factory.updateExpressionStatement(node, told(expression, expression.left.getText(sourceFile), "bind", ts.visitEachChild(expression, visit, context)));
				}

				// (`count++`, whose own value is the one before)
				if (ts.isPostfixUnaryExpression(expression) || (ts.isPrefixUnaryExpression(expression) && (expression.operator === ts.SyntaxKind.PlusPlusToken || expression.operator === ts.SyntaxKind.MinusMinusToken))) {
					return factory.updateExpressionStatement(node, told(expression, expression.operand.getText(sourceFile), "bind", factory.createPrefixUnaryExpression(expression.operator, ts.visitNode(expression.operand, visit) as ts.UnaryExpression)));
				}
			}

			return undefined;
		}

		/** A function: its parameters' own children (defaults, decorators) visited, and its body counted. */
		function visitFunction(node: FunctionWithBody): ts.Node {
			const body = countedBody(node);
			const updated = ts.visitEachChild<FunctionWithBody>(node, (child) => (child === node.body
				? child
				: visit(child)), context);

			return replaceBody(factory, updated, body);
		}

		return ts.visitNode(sourceFile, visit) as ts.SourceFile;
	};

	return {
		"before": before,
		"sites": () => sites,
		"places": places,
		"functions": functions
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

// A function or a class, which takes its name from what it's put in: one handed on to be told would have none.
function namesItself(node: ts.Expression): boolean {
	return ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)
		? namesItself(node.expression)
		: ts.isFunctionLike(node) || ts.isClassExpression(node);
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
