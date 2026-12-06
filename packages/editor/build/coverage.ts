import type { Plugin } from "vite";
import { createHash } from "node:crypto";
import * as path from "node:path";
import * as url from "node:url";
import { instrument } from "almostnode/instrument";
import ts from "typescript";
import { preludeOf } from "../shared/evidence-runtime";

const REPO = path.resolve(url.fileURLToPath(new URL("../../../", import.meta.url))).split(path.sep).join("/");

function ours(id: string): string | undefined {
	const file = id.split("?")[0];

	if (!file.startsWith(REPO + "/") || !/\.(m?[jt]sx?)$/u.test(file)) {
		return undefined;
	}

	const relative = file.slice(REPO.length + 1);
	const linked = /^.*node_modules\/(?:@brianjenkins94\/)?((?:account|almostnode|bablr-language-ts|editor-api|hub|observability|playwright|theme|tsval)\/.*)$/u.exec(relative);

	if ((relative.includes("node_modules/") && linked === null) || /\/(?:dist|test|fixtures)\//u.test(relative) || /\.test\.[mc]?[jt]sx?$/u.test(relative) || relative.endsWith("almostnode/frameworks/instrument.ts") || relative === "packages/editor/shared/socket-gate.ts") {
		return undefined;
	}

	return linked === null
		? relative
		: "packages/" + linked[1];
}

export function blobOid(code: string): string {
	return createHash("sha1").update(`blob ${String(Buffer.byteLength(code))}\0`).update(code).digest("hex");
}

export function instrumented(code: string, id: string): string | undefined {
	const name = ours(id);

	if (name === undefined) {
		return undefined;
	}

	const version = blobOid(code);
	const sites = instrument(name, version, "coverage");
	const output = ts.transpileModule(code, {
		"fileName": name,
		"compilerOptions": {
			"module": ts.ModuleKind.ESNext,
			"target": ts.ScriptTarget.ESNext,
			"jsx": ts.JsxEmit.Preserve,
			"allowJs": true,
			"verbatimModuleSyntax": false,
			"useDefineForClassFields": true
		},
		"transformers": {
			"before": [sites.before]
		}
	}).outputText;

	return `${preludeOf(name, version, sites.sites())}\n${output}`;
}

export function coverage(): Plugin[] {
	if (process.env["COVERAGE"] === "0") {
		return [];
	}

	return [
		{
			"name": "coverage",
			"enforce": "pre",
			"transform": (code, id) => {
				const counted = instrumented(code, id);

				return counted === undefined
					? undefined
					: { "code": counted, "map": null };
			}
		}
	];
}
