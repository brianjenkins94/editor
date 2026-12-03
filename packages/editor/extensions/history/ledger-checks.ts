import type { Feature } from "@brianjenkins94/util/silo/features";
import { includeByDefault } from "@brianjenkins94/util/silo/history";
import { featurePath } from "@brianjenkins94/util/silo/layout";
import type { LedgerFiles } from "@brianjenkins94/util/silo/ledger";
import { declaredDrift, declaredFeatures, drift, isOwnedCode, ledgerFileDrift, parseLedger } from "@brianjenkins94/util/silo/ledger";
import { areaReach, ranByFile } from "@brianjenkins94/util/silo/observed";

const DOC_LINES = 60;

export interface Decisions {
	"target": string;
	"ledger": ({ "name": string } & ReturnType<typeof parseLedger>[string])[];
	"docs": { "doc": string; "line": number; "heading": string; "text": string }[];
	"counts": { "docs": number };
}

export function decisionsFor(target: unknown, ledgerFiles: LedgerFiles | undefined, texts: ReadonlyMap<string, string>): Decisions | undefined {
	if (typeof target !== "string" || target.trim() === "") {
		return undefined;
	}

	const wanted = target.trim().replace(/^\/workspace\//u, "");
	const isPath = wanted.includes("/") || /\.[a-z]+$/u.test(wanted);
	const names = isPath
		? [
				...new Set([wanted, wanted.split("/").at(-1) ?? wanted])
			]
		: [wanted];
	const words = names.map((name) => new RegExp(`(?<![\\w$/.-])${name.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?![\\w$])`, "u"));
	const said = (text: string | undefined): boolean => text !== undefined && words.some((word) => word.test(text));
	const holds = (paths: string[] | undefined): boolean => isPath && (paths ?? []).some((each) => wanted === each.replace(/\/+$/u, "") || wanted.startsWith(each.replace(/\/+$/u, "") + "/"));
	const ledger = parseLedger(ledgerFiles);
	const entries = Object.entries(ledger).filter(([name, entry]) => said(name) || said(entry.why) || said(entry.key) || holds(entry.paths) || holds(entry.tests) || (entry.ways ?? []).some((key) => said(key))).map(([name, entry]) => ({ "name": name, ...entry }));
	const docs: Decisions["docs"] = [];

	for (const [file, text] of [...texts].filter(([path]) => path.endsWith(".md")).sort(([left], [right]) => left.localeCompare(right))) {
		let heading = "";

		for (const [index, line] of text.split("\n").entries()) {
			if (/^#{1,6} /u.test(line)) {
				heading = line.replace(/^#+ /u, "");
			} else if (said(line)) {
				docs.push({
					"doc": file,
					"line": index + 1,
					"heading": heading,
					"text": line.trim().slice(0, 240)
				});
			}
		}
	}

	return {
		"target": wanted,
		"ledger": entries,
		"docs": docs.slice(0, DOC_LINES),
		"counts": { "docs": docs.length }
	};
}

export interface Placed {
	"path": string;
	"line": number;
	"length": number;
	"check": string;
	"message": string;
}

export function driftOf(ledgerFiles: readonly (readonly [string, string])[] | undefined, files: ReadonlySet<string>, texts: ReadonlyMap<string, string>, features: ReadonlyMap<string, Feature>, today: string, reachText?: string): Placed[] {
	const ledger = parseLedger(ledgerFiles);
	const where = new Map<string, { "path": string; "text": string }>();

	for (const [path, text] of ledgerFiles ?? []) {
		const [name] = Object.keys(parseLedger([[path, text]]));

		if (name !== undefined && !where.has(name)) {
			where.set(name, { "path": path, "text": text });
		}
	}
	const exists = (path: string): boolean => files.has(path) || [...files].some((file) => file.startsWith(path.replace(/\/+$/u, "") + "/"));
	const found = [...drift(ledger, {
		"today": today,
		"ways": [
			...features.values()
		].map((feature) => ({
			"key": feature.key,
			"facet": feature.facet,
			"id": feature.id,
			"sides": feature.sides
		})),
		"exists": exists,
		"docs": [...texts].filter(([path]) => path.endsWith(".md")).map(([path, text]) => ({ "file": path, "text": text })),
		"code": [...texts].filter(([path]) => !path.endsWith(".md") && includeByDefault(path)).map(([path, text]) => ({ "file": path, "text": text })),
		...declaredFeatures(ledger).length === 0
			? {}
			: {
					"owned": {
						"files": [...files].filter(isOwnedCode),
						"ran": ranByFile(reachText)
					}
				}
	}), ...declaredDrift(ledger, { "ways": [], "exists": exists, "areas": areaReach(ledger, reachText)?.features }).filter((each) => each.check === "no area" || each.check === "misplaced")];
	const placedAt = (path: string, text: string | undefined, check: string, message: string, needle?: string): Placed => {
		const lines = (text ?? "").split("\n");
		const line = Math.max(0, needle === undefined ? 0 : lines.findIndex((each) => each.includes(needle)));

		return { "path": path, "line": line, "length": lines[line]?.length ?? 0, "check": check, "message": message };
	};
	const said = (each: { "check": string; "message": string; "code": string; "decision": string }): string => `${each.check}: ${each.message} — change the code: ${each.code}; or the decision: ${each.decision}`;
	const ownFiles = (ledgerFiles ?? []).flatMap(([path, text]) => ledgerFileDrift([[path, text]]).map((each) => placedAt(path, text, each.check, said(each))));
	const twice = ledgerFileDrift(ledgerFiles ?? []).filter((each) => each.check === "named twice").map((each) => placedAt(each.message.slice(each.message.lastIndexOf(" and ") + " and ".length), undefined, each.check, said(each)));

	return [...ownFiles, ...twice, ...found.map((each) => {
		const message = said(each);

		if (each.check === "unowned file" || each.check === "owned twice") {
			return placedAt(each.message.slice(0, each.message.indexOf(" is owned")), undefined, each.check, message);
		}

		if (each.entry === undefined) {
			const declared = [...features.values()].find((feature) => each.message.startsWith(`${feature.facet} ${feature.id} `) || each.message.startsWith(`setting ${feature.id} `));

			return placedAt(declared?.files[0] ?? "package.json", undefined, each.check, message);
		}

		const at = where.get(each.entry);

		return placedAt(at?.path ?? featurePath(each.entry), at?.text, each.check, message, "\"name\":");
	})];
}
