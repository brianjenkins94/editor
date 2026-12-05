import type { EvidenceStore, SpanEvidence } from "@brianjenkins94/editor-api/evidence";
import * as vscode from "vscode";

const CODE = [
	{ "scheme": "file", "language": "typescript" },
	{ "scheme": "file", "language": "typescriptreact" },
	{ "scheme": "file", "language": "javascript" },
	{ "scheme": "file", "language": "javascriptreact" }
];

function valueSite(type: string | undefined): string {
	if (type === "MemberExpression" || type === "CallExpression") {
		return "`?.` — what it tested";
	}

	if (type === "BinaryExpression") {
		return "`??` — its left side";
	}

	if (type === "Return" || type === "ArrowFunctionExpression") {
		return "Returned";
	}

	// (a declaration's and an assignment's values, D-11)
	if (type === "VariableDeclarator") {
		return "Declared — what it was given";
	}

	if (type === "AssignmentExpression") {
		return "Assigned";
	}

	return type?.endsWith("Pattern") === true || type === "Identifier" || type === "Parameter"
		? "Parameter — what was passed"
		: "Values";
}

export function branchSite(type: string | undefined): { "name": string; "arms": string[] } {
	if (type === "If") {
		return {
			"name": "`if`",
			"arms": ["then", "else"]
		};
	}

	if (type === "TernaryExpression") {
		return {
			"name": "`?:`",
			"arms": ["true", "false"]
		};
	}

	return type === "BinaryExpression"
		? {
				"name": "`&&` / `||`",
				"arms": ["right side ran", "short-circuited"]
			}
		: {
				"name": "Branch",
				"arms": ["first", "second"]
			};
}

const count = (amount: number): string => amount.toLocaleString("en-US");
const times = (amount: number): string => `${count(amount)}×`;

function runs(amount: number, coarse = false): string {
	return `${count(amount)}${coarse ? "+" : ""} run${amount === 1 && !coarse
		? ""
		: "s"}`;
}

function share(part: number, whole: number): string {
	return `${whole === 0
		? 0
		: Math.round(part / whole * 100)}%`;
}

const bar = (part: number, whole: number): string => "█".repeat(Math.max(1, Math.round(part / Math.max(whole, 1) * 10))).padEnd(10, "░");

export function describe(evidence: SpanEvidence, type: string | undefined, declared?: string): string | undefined {
	const { value, branch } = evidence;

	if (value?.coarse === true) {
		return [
			`**${valueSite(type)}** — in ${runs(value.ever, true)}, ${value.nullish === 0
				? "never nullish"
				: "nullish seen"}${value.nullish === 0 && value.claimed === true
				? ", claimed"
				: ""}`,
			`Observed ${Object.keys(value.tags).map((tag) => `\`${tag}\``).join(", ")}${declared === undefined
				? ""
				: ` · declared \`${declared}\``}`
		].join("\n\n");
	}

	if (value !== undefined) {
		const kinds = Object.entries(value.tags).sort(([, left], [, right]) => right - left).map(([tag, seen]) => `\`${tag}\` ${bar(seen, value.seen)} ${share(seen, value.seen)}`);
		const samples = evidence.samples === undefined || evidence.samples.length === 0
			? []
			: [`Seen here: ${evidence.samples.map((sample) => (typeof sample === "string"
					? JSON.stringify(sample)
					: String(sample))).join(", ")}`];

		const types = declared === undefined
			? []
			: [`Declared \`${declared}\` · observed ${Object.keys(value.tags).map((tag) => `\`${tag}\``).join(", ")}`];

		return [
			`**${valueSite(type)}** — ${count(value.seen)} value${value.seen === 1
				? ""
				: "s"} in ${runs(value.ever)}, ${value.nullish === 0
				? "never nullish"
				: `nullish ${times(value.nullish)}`}`,
			...kinds,
			...types,
			...samples
		].join("\n\n");
	}

	if (branch?.coarse === true) {
		const { name, arms } = branchSite(type);

		return `**${name}** — ${branch.arms.map((ran, arm) => `${arms[arm] ?? `arm ${arm + 1}`} ${ran === 0
			? "never ran"
			: "taken"}`).join(" · ")}, in ${runs(branch.ever, true)}${branch.claimed === true && branch.arms.filter((ran) => ran > 0).length === 1
			? ", claimed"
			: ""}`;
	}

	if (branch !== undefined) {
		const { name, arms } = branchSite(type);
		const total = branch.arms.reduce((sum, ran) => sum + ran, 0);

		return `**${name}** — ${branch.arms.map((ran, arm) => (ran === 0
			? `${arms[arm] ?? `arm ${arm + 1}`} never ran`
			: `${arms[arm] ?? `arm ${arm + 1}`} ${times(ran)} (${share(ran, total)})`)).join(" · ")}, in ${runs(branch.ever)}`;
	}

	return undefined;
}

export function registerHover(context: vscode.ExtensionContext, store: EvidenceStore): void {
	context.subscriptions.push(vscode.languages.registerHoverProvider(CODE, {
		"provideHover": async (document, position) => {
			const offset = document.offsetAt(position);
			const placed = await store.placed(document);
			const [here] = (placed ?? []).filter(({ start, end, evidence }) => start <= offset && offset < end && (evidence.value !== undefined || evidence.branch !== undefined)).sort((left, right) => (left.end - left.start) - (right.end - right.start));
			const declared = here?.evidence.value === undefined
				? undefined
				: await Promise.resolve(vscode.commands.executeCommand<{ "body"?: { "types"?: (string | null)[] } } | undefined>("typescript.tsserverRequest", "_types.at", {
						"path": document.uri.path,
						"ranges": [
							{ "start": here.start, "end": here.end }
						],
						"tested": true
					})).then((response) => response?.body?.types?.[0] ?? undefined, () => undefined);
			const text = here === undefined
				? undefined
				: describe(here.evidence, here.type, declared);

			return text === undefined
				? undefined
				: new vscode.Hover(new vscode.MarkdownString(text), new vscode.Range(document.positionAt(here.start), document.positionAt(here.end)));
		}
	}));
}
