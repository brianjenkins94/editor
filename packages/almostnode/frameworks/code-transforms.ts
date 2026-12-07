// The editor's: only what the Vite dev server uses, React Refresh. (a module's ES syntax is TypeScript's CommonJS emit's)
// Upstream's CSS modules and npm import rewriting are cut, and css-tree with them.

import * as acorn from "acorn";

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
