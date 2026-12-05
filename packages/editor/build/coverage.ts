import type { Plugin } from "vite";
import { createHash } from "node:crypto";
import * as path from "node:path";
import * as url from "node:url";
import { instrument } from "almostnode/instrument";
import ts from "typescript";

const REPO = path.resolve(url.fileURLToPath(new URL("../../../", import.meta.url))).split(path.sep).join("/");

const RUNTIME = `globalThis.__evidence ??= (() => { const modules = new Map(); const marks = new Map(); const realm = Math.random().toString(36).slice(2); let channel; try { channel = new BroadcastChannel(${JSON.stringify("editor.coverage")}); channel.onmessage = ({ data }) => { if (data?.ask === "realms") { channel.postMessage({ answer: data.nonce, realm }); } else if (data?.ask === "ran" && data.realms?.includes(realm)) { const ran = api.ran(); channel.postMessage({ answer: data.nonce, realm, ran, versions: api.versions(ran) }); } else if (data?.ask === "evidence") { const known = new Set(data.known ?? []); channel.postMessage({ answer: data.nonce, realm, modules: [...modules.values()].map(({ file, version, statements }) => ({ file, version, counts: statements.map(({ count }) => count), ...known.has(realm + "\\0" + file + "\\0" + version) ? {} : { statements: statements.map(({ start, end }) => [...start, ...end]) } })) }); } else if (data?.ask === "mark") { api.mark(data.id); } else if (data?.ask === "since") { const ran = api.since(data.id); if (ran !== undefined) { channel.postMessage({ answer: data.nonce, realm, ran, versions: api.versions(ran) }); } } }; } catch {} const api = { ran() { const ran = {}; for (const { file, statements } of modules.values()) { for (const { start, end, count } of statements) { if (count > 0) { (ran[file] ??= []).push([start[0], end[0]]); } } } return ran; }, versions(ran) { const versions = {}; for (const { file, version } of modules.values()) { if (ran[file] !== undefined) { versions[file] = version; } } return versions; }, module(file, version, table) { const key = file + "\\0" + version; let known = modules.get(key); if (known === undefined) { known = { file, version, statements: table.map(([kind, startLine, startCharacter, endLine, endCharacter]) => ({ kind, start: [startLine, startCharacter], end: [endLine, endCharacter], count: 0 })) }; modules.set(key, known); } return { s(site) { known.statements[site].count += 1; } }; }, mark(id) { if (!marks.has(id)) { marks.set(id, new Map([...modules].map(([key, { statements }]) => [key, statements.map(({ count }) => count)]))); } }, since(id) { const before = marks.get(id); if (before === undefined) { return undefined; } marks.delete(id); const ran = {}; for (const [key, { file, statements }] of modules) { const was = before.get(key) ?? []; statements.forEach(({ start, end, count }, index) => { if (count > (was[index] ?? 0)) { (ran[file] ??= []).push([start[0], end[0]]); } }); } return ran; }, publish() { try { channel?.postMessage({ answer: "published", realm, modules: [...modules.values()].map(({ file, version, statements }) => ({ file, version, counts: statements.map(({ count }) => count), statements: statements.map(({ start, end }) => [...start, ...end]) })) }); } catch {} }, evidence: () => [...modules.values()] }; try { globalThis.addEventListener?.("pagehide", () => { api.publish(); }); } catch {} return api; })();`;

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
	const table = JSON.stringify(sites.sites().map((site) => [
		site.kind,
		...site.start,
		...site.end
	]));
	const identity = "(_, x) => x";
	const prelude = `${RUNTIME}const __ev = { ...globalThis.__evidence.module(${JSON.stringify(name)}, ${JSON.stringify(version)}, ${table}), v: ${identity}, b: ${identity}, a: ${identity}, o: ${identity}, c(_, __, x) { return x; }, p() {}, e() {}, k: ${identity}, x() {} };`;

	return `${prelude}\n${output}`;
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
