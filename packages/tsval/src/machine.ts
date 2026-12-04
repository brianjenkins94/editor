import type { Closure } from "./bindings";
import ts from "typescript";
import { hoist, Imported, notYet, property, Scope } from "./bindings";
import { EXPRESSIONS } from "./expressions";
import { bindImports, bindNamed, Module, resolve } from "./module";
import { STATEMENTS } from "./statements";

// What a package or a built-in exports, by its specifier and the file importing it: the host's, as tsval runs only the
// program's own files.
export type Load = (specifier: string, from: string) => unknown;

// A statement keeps what it holds while its body runs, like a loop's iterator, on its frame, so a return that leaves it
// drops it with the frame.
// A pattern or parameter frame holds what it binds, as `value`.
export interface Frame { "node": ts.Node; "phase": number; "scope": Scope; "iterator"?: Iterator<unknown>; "value"?: unknown }

export type Handler = (machine: Machine, frame: Frame) => void;

// What the language itself gives every program (ECMAScript's global object): a host's own, like `fetch` or `document`,
// is only what the run is given.
const BUILT_INS = new Set([
	"AggregateError",
	"Array",
	"ArrayBuffer",
	"BigInt",
	"Boolean",
	"DataView",
	"Date",
	"Error",
	"Infinity",
	"JSON",
	"Map",
	"Math",
	"NaN",
	"Number",
	"Object",
	"Promise",
	"RangeError",
	"ReferenceError",
	"Reflect",
	"RegExp",
	"Set",
	"String",
	"Symbol",
	"SyntaxError",
	"TypeError",
	"Uint8Array",
	"URIError",
	"WeakMap",
	"WeakRef",
	"WeakSet",
	"decodeURIComponent",
	"encodeURIComponent",
	"isFinite",
	"isNaN",
	"parseFloat",
	"parseInt",
	"undefined"
]);

// What the editor's coverage counts (almostnode's instrument.ts): a statement that runs, not a declaration made before them.
function counted(node: ts.Statement) {
	return node.kind >= ts.SyntaxKind.FirstStatement && node.kind <= ts.SyntaxKind.LastStatement && !(ts.isVariableStatement(node) && node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword));
}

const HANDLERS = new Map<ts.SyntaxKind, Handler>([
	...STATEMENTS,
	...EXPRESSIONS
]);

export class Machine {
	public readonly frames: Frame[] = [];
	public readonly values: unknown[] = [];
	public readonly globals: Record<string, unknown>;
	public readonly modules = new Map<string, Module>();
	public readonly ran = new Map<string, Set<number>>();

	public readonly load: Load;

	public constructor(globals: Record<string, unknown>, load?: Load) {
		this.load = load;
		this.globals = globals;

		// The run's globals are the program's global object, so the built-ins go on it, out of its keys as the language's
		// are, and `globalThis` is it.
		for (const name of [...BUILT_INS, "globalThis"]) {
			if (!Object.hasOwn(globals, name)) {
				Object.defineProperty(globals, name, {
					"configurable": true,
					"writable": true,
					"value": name === "globalThis"
						? globals
						: (globalThis as Record<string, unknown>)[name]
				});
			}
		}
	}

	public enter(node: ts.Node, scope = this.frames.at(-1).scope): void {
		this.frames.push({ "node": node, "phase": 0, "scope": scope });
	}

	public leave(value: unknown): void {
		this.frames.pop();
		this.values.push(value);
	}

	public statement(node: ts.Statement, scope = this.frames.at(-1).scope): void {
		if (counted(node)) {
			const sourceFile = node.getSourceFile();
			const lines = this.ran.get(sourceFile.fileName) ?? new Set();

			lines.add(sourceFile.getLineAndCharacterOfPosition(node.getStart()).line);
			this.ran.set(sourceFile.fileName, lines);
		}

		this.enter(node, scope);
	}

	public declares(name: string, scope: Scope): boolean {
		for (let each = scope; each !== undefined; each = each.parent) {
			if (each.bindings.has(name)) {
				return true;
			}
		}

		return Object.hasOwn(this.globals, name);
	}

	public lookup(name: string, scope: Scope): unknown {
		for (let each = scope; each !== undefined; each = each.parent) {
			if (each.bindings.has(name)) {
				const value = each.bindings.get(name);

				if (!(value instanceof Imported)) {
					return value;
				}

				return value.source instanceof Scope
					? this.lookup(value.name, value.source)
					: property(value.source, value.name);
			}
		}

		if (Object.hasOwn(this.globals, name)) {
			return this.globals[name];
		}

		throw new ReferenceError(name + " is not defined");
	}

	// (TypeScript names a source file with forward slashes, so every path here is one)
	public module(file: string): Module {
		const module = new Module(file);

		this.modules.set(file, module);

		return module;
	}

	public start(module: Module): void {
		this.enter(module.sourceFile, module.scope);
	}

	// The module's functions are declared and its imports and re-exports bound, then the files they're from that haven't
	// run are pushed above it, last first, so the first runs first.
	public link(sourceFile: ts.SourceFile, scope: Scope): void {
		const starting: Module[] = [];
		// (a package loads here, from the host, before the program's files this one imports run)
		const load = (specifier: ts.Expression): Module | object => {
			const { text } = specifier as ts.StringLiteral;

			if (!text.startsWith(".")) {
				if (this.load === undefined) {
					throw new Error(`Loading the package ${text} takes a host's load, and this run has none.`);
				}

				return this.load(text, sourceFile.fileName) as object;
			}

			const file = resolve(text, sourceFile.fileName);
			const imported = this.modules.get(file) ?? this.module(file);

			// (one queued by another importer but not started yet is started above this one too, so it runs before this one)
			if (!imported.linked && !starting.includes(imported)) {
				starting.push(imported);
			}

			return imported;
		};

		hoist(this, sourceFile.statements, scope);

		for (const statement of sourceFile.statements) {
			if (ts.isImportDeclaration(statement) && statement.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword) {
				bindImports(statement, load(statement.moduleSpecifier), scope, this);
			} else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
				const { exportClause, moduleSpecifier } = statement;

				if (moduleSpecifier === undefined || exportClause === undefined || !ts.isNamedExports(exportClause)) {
					throw notYet(statement);
				}

				const from = load(moduleSpecifier);

				bindNamed(exportClause.elements, from instanceof Module
					? from.scope
					: from, scope);
			}
		}

		for (const imported of starting.toReversed()) {
			this.start(imported);
		}
	}

	// What a declaration names: an identifier takes the value, and a pattern takes it apart on a frame of its own, above
	// the caller's, so a default in it is evaluated as any expression is.
	public declare(name: ts.BindingName, value: unknown, scope: Scope): void {
		if (ts.isIdentifier(name)) {
			scope.bindings.set(name.text, value);
		} else {
			this.frames.push({
				"node": name,
				"phase": 0,
				"scope": scope,
				"value": value
			});
		}
	}

	// The body's frame goes on the stack, in a scope holding the parameters. A parameter that's a pattern, or is left
	// undefined and has a default, is bound first, in order, from a frame of its own above the body's.
	public call(callee: Closure, values: unknown[]): void {
		const { declaration } = callee;
		const scope = new Scope(callee.scope);
		const pending: Frame[] = [];

		declaration.parameters.forEach(function(parameter, index) {
			const value = parameter.dotDotDotToken === undefined
				? values[index]
				: values.slice(index);

			if (ts.isIdentifier(parameter.name) && (parameter.initializer === undefined || value !== undefined)) {
				scope.bindings.set(parameter.name.text, value);
			} else {
				pending.push({
					"node": parameter,
					"phase": 0,
					"scope": scope,
					"value": value
				});
			}
		});

		this.enter(declaration.body, scope);
		this.frames.push(...pending.toReversed());
	}

	// A program function native code called, as `[1, 2].map(double)` calls `double`: it runs to its end here, its frames
	// above the native caller's, and what it returns is what the native call gets. What it throws leaves its frames.
	public nested(callee: Closure, values: unknown[]): unknown {
		const frames = this.frames.length;
		const stack = this.values.length;

		try {
			this.call(callee, values);

			while (this.frames.length > frames) {
				this.step();
			}

			return this.values.pop();
		} catch (error) {
			this.frames.length = frames;
			this.values.length = stack;

			throw error;
		}
	}

	public step(): void {
		const frame = this.frames.at(-1);
		const handler = HANDLERS.get(frame.node.kind);

		if (handler === undefined) {
			throw notYet(frame.node);
		}

		handler(this, frame);
	}
}
