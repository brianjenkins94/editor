import type { Finding } from "@brianjenkins94/util/silo/work";

export interface Problem { "path": string; "line": number; "check": string; "message": string }

const SAID = /^(?<check>[^:]+): (?<message>.*) — change the code: (?<code>.*); or the decision: (?<decision>.*)$/su;

export function entryLines(ledgerText: string): Map<number, string> {
	const lines = new Map<number, string>();

	for (const [index, line] of ledgerText.split("\n").entries()) {
		const key = /^ {2}"(?<name>(?:[^"\\]|\\.)+)": \{/u.exec(line)?.groups?.["name"];

		if (key !== undefined && key !== "$version") {
			lines.set(index, JSON.parse(`"${key}"`) as string);
		}
	}

	return lines;
}

export function findingsOf(problems: readonly Problem[], ledgerPath: string, ledgerText: string): Finding[] {
	const entries = [
		...entryLines(ledgerText)
	].toSorted(([one], [other]) => one - other);

	return problems.map((problem) => {
		const said = SAID.exec(problem.message)?.groups;
		const entry = problem.path === ledgerPath
			? entries.findLast(([line]) => line <= problem.line)?.[1]
			: undefined;

		return {
			"check": problem.check,
			...entry === undefined
				? {}
				: { "entry": entry },
			"message": said?.["message"] ?? problem.message,
			"code": said?.["code"] ?? "",
			"decision": said?.["decision"] ?? ""
		};
	});
}

export const testFileOf = (id: string): string => id.slice(0, id.indexOf("#"));

export const testTitleOf = (id: string): string => id.slice(id.indexOf("#") + 1);
