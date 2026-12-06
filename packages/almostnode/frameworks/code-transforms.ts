// The editor's: only what the runtime and the Vite dev server use, the ESM-to-CJS transform and React Refresh.
// Upstream's CSS modules and npm import rewriting are cut, and css-tree with them.

import * as acorn from "acorn";

/**
 * ESM to CJS transform using acorn AST parsing.
 * Used in non-browser (test) environments where esbuild is unavailable.
 * Falls back to regex if acorn fails to parse.
 */
export function transformEsmToCjsSimple(code: string): string {
	try {
		return transformEsmToCjsAst(code);
	} catch {
		return transformEsmToCjsRegex(code);
	}
}

function importReplacement(node: acorn.ImportDeclaration): string {
	const source = node.source.value;
	const specs = node.specifiers;

	if (specs.length === 0) {
		// Side-effect import: import './polyfill'
		return `require(${JSON.stringify(source)})`;
	}

	const defaultSpec = specs.find((spec) => spec.type === "ImportDefaultSpecifier");
	const nsSpec = specs.find((spec) => spec.type === "ImportNamespaceSpecifier");
	const namedSpecs = specs.filter((spec) => spec.type === "ImportSpecifier");

	const parts: string[] = [];

	if (defaultSpec) {
		parts.push(`const ${defaultSpec.local.name} = require(${JSON.stringify(source)})`);
	}

	if (nsSpec) {
		parts.push(`const ${nsSpec.local.name} = require(${JSON.stringify(source)})`);
	}

	if (namedSpecs.length > 0) {
		const bindings = namedSpecs.map(function(spec) {
			const importedName = (spec.imported as acorn.Identifier).name;

			if (importedName === spec.local.name) {
				return spec.local.name;
			}

			return `${importedName}: ${spec.local.name}`;
		}).join(", ");

		// Mixed (import React, { useState } from 'react'): the default is already handled, so this destructures from the same require.
		parts.push(`const { ${bindings} } = require(${JSON.stringify(source)})`);
	}

	return parts.join(";\n");
}

function exportNamedReplacement(node: acorn.ExportNamedDeclaration, code: string): string | undefined {
	if (node.declaration) {
		const decl = node.declaration;

		if (decl.type === "FunctionDeclaration" || decl.type === "ClassDeclaration") {
			const { name } = decl.id;
			const declCode = code.slice(decl.start, node.end);

			return `exports.${name} = ${declCode}`;
		}

		if (decl.type === "VariableDeclaration") {
			// export const X = ..., export let Y = ...
			const parts: string[] = [];

			for (const declarator of decl.declarations) {
				const { name } = declarator.id as acorn.Identifier;
				const initCode = declarator.init
					? code.slice(declarator.init.start, declarator.init.end)
					: "undefined";

				parts.push(`exports.${name} = ${initCode}`);
			}

			return parts.join(";\n");
		}

		return undefined;
	}

	const parts: string[] = [];

	if (node.source) {
		// Re-export: export { X } from './module'
		const source = node.source.value;
		const tmpVar = `__reexport_${node.start}`;

		parts.push(`const ${tmpVar} = require(${JSON.stringify(source)})`);
		for (const spec of node.specifiers) {
			parts.push(`exports.${(spec.exported as acorn.Identifier).name} = ${tmpVar}.${(spec.local as acorn.Identifier).name}`);
		}
	} else {
		// Local re-export: export { foo, bar }
		for (const spec of node.specifiers) {
			parts.push(`exports.${(spec.exported as acorn.Identifier).name} = ${(spec.local as acorn.Identifier).name}`);
		}
	}

	return parts.join(";\n");
}

function transformEsmToCjsAst(code: string): string {
	const ast = acorn.parse(code, { "ecmaVersion": "latest", "sourceType": "module" });

	// Collect replacements as [start, end, replacement] sorted by start descending
	const replacements: [number, number, string][] = [];

	for (const node of ast.body) {
		let replacement: string | undefined;

		if (node.type === "ImportDeclaration") {
			replacement = importReplacement(node);
		} else if (node.type === "ExportDefaultDeclaration") {
			// export default function X() {}, class X {} or <expression> → module.exports = …
			replacement = `module.exports = ${code.slice(node.declaration.start, node.end)}`;
		} else if (node.type === "ExportNamedDeclaration") {
			replacement = exportNamedReplacement(node, code);
		} else if (node.type === "ExportAllDeclaration") {
			// export * from './helpers'
			replacement = `Object.assign(exports, require(${JSON.stringify(node.source.value)}))`;
		}

		if (replacement !== undefined) {
			replacements.push([node.start, node.end, replacement]);
		}
	}

	// Apply replacements from end to start to preserve positions
	let result = code;

	replacements.sort((one, other) => other[0] - one[0]);
	for (const [start, end, replacement] of replacements) {
		result = result.slice(0, start) + replacement + result.slice(end);
	}

	return result;
}

/** Regex-based ESM→CJS fallback for code acorn can't parse. */
function transformEsmToCjsRegex(code: string): string {
	let transformed = code;

	transformed = transformed.replace(
		/import\s+(\w+)\s+from\s+['"]([^'"]+)['"]/gu,
		"const $1 = require(\"$2\")"
	);
	transformed = transformed.replace(
		/import\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"]/gu,
		"const {$1} = require(\"$2\")"
	);
	transformed = transformed.replace(
		/export\s+default\s+function\s+(\w+)/gu,
		"module.exports = function $1"
	);
	transformed = transformed.replace(
		/export\s+default\s+function\s*\(/gu,
		"module.exports = function("
	);
	transformed = transformed.replace(
		/export\s+default\s+/gu,
		"module.exports = "
	);
	transformed = transformed.replace(
		/export\s+async\s+function\s+(\w+)/gu,
		"exports.$1 = async function $1"
	);
	transformed = transformed.replace(
		/export\s+function\s+(\w+)/gu,
		"exports.$1 = function $1"
	);
	transformed = transformed.replace(
		/export\s+const\s+(\w+)\s*=/gu,
		"exports.$1 ="
	);

	return transformed;
}

/**
 * Add React Refresh registration to transformed code.
 * This enables true HMR (state-preserving) for React components.
 * Shared between NextDevServer and ViteDevServer.
 */
export function addReactRefresh(code: string, filename: string): string {
	const components = detectReactComponents(code);

	// (a module with no components doesn't accept its update: run again in place, it would run beside what it did the
	// first time, so the page reloads instead, as Vite's does)
	if (components.length === 0) {
		return code;
	}

	const registrations = components
		.map((name) => `  $RefreshReg$(${name}, "${filename} ${name}");`)
		.join("\n");

	return `// HMR Setup
import.meta.hot = window.__vite_hot_context__("${filename}");

${code}

// React Refresh Registration
if (import.meta.hot) {
${registrations}
  import.meta.hot.accept(() => {
    if (window.$RefreshRuntime$) {
      window.$RefreshRuntime$.performReactRefresh();
    }
  });
}
`;
}

function isUppercaseStart(name: string): boolean {
	return name.length > 0 && name[0] >= "A" && name[0] <= "Z";
}

/**
 * Detect React components using acorn AST parsing.
 * Components are top-level functions/arrows with uppercase names.
 * Falls back to regex if acorn fails.
 */
function detectReactComponents(code: string): string[] {
	try {
		return detectReactComponentsAst(code);
	} catch {
		return detectReactComponentsRegex(code);
	}
}

function isComponentDeclarator(declarator: acorn.VariableDeclarator): boolean {
	if (declarator.id.type !== "Identifier" || !isUppercaseStart(declarator.id.name) || !declarator.init) {
		return false;
	}

	const initType = declarator.init.type;

	// Only a function or arrow counts, or React.memo(Component) and React.forwardRef(...), not a string, number or object.
	return initType === "ArrowFunctionExpression"
		|| initType === "FunctionExpression"
		|| initType === "CallExpression";
}

function componentNames(node: acorn.Program["body"][number]): string[] {
	const declaration = node.type === "ExportDefaultDeclaration" || node.type === "ExportNamedDeclaration"
		? node.declaration
		: node;

	// function App() {}, async function App() {}, and either exported, default or not
	if (declaration?.type === "FunctionDeclaration") {
		return declaration.id && isUppercaseStart(declaration.id.name)
			? [declaration.id.name]
			: [];
	}

	// const App = () => {} or const App = function() {}, and either exported
	if (declaration?.type === "VariableDeclaration") {
		return declaration.declarations
			.filter(isComponentDeclarator)
			.map((declarator) => (declarator.id as acorn.Identifier).name);
	}

	return [];
}

function detectReactComponentsAst(code: string): string[] {
	const ast = acorn.parse(code, { "ecmaVersion": "latest", "sourceType": "module" });
	const components: string[] = [];

	for (const node of ast.body) {
		for (const name of componentNames(node)) {
			if (!components.includes(name)) {
				components.push(name);
			}
		}
	}

	return components;
}

function detectReactComponentsRegex(code: string): string[] {
	const components: string[] = [];

	const funcDeclRegex = /(?:^|\n)(?:export\s+)?(?:async\s+)?function\s+([A-Z][a-zA-Z0-9]*)\s*\(/gu;

	for (const match of code.matchAll(funcDeclRegex)) {
		if (!components.includes(match[1])) {
			components.push(match[1]);
		}
	}

	const arrowRegex = /(?:^|\n)(?:export\s+)?(?:const|let|var)\s+([A-Z][a-zA-Z0-9]*)\s*=/gu;

	for (const match of code.matchAll(arrowRegex)) {
		if (!components.includes(match[1])) {
			components.push(match[1]);
		}
	}

	return components;
}
