import type { Finding } from "@brianjenkins94/util/silo/work";

export interface Problem { "path": string; "line": number; "check": string; "message": string }

const SAID = /^(?<check>[^:]+): (?<message>.*) — change the code: (?<code>.*); or the decision: (?<decision>.*)$/su;

export function findingsOf(problems: readonly Problem[], features: ReadonlyMap<string, string>): Finding[] {
	return problems.map((problem) => {
		const said = SAID.exec(problem.message)?.groups;
		const entry = features.get(problem.path);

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
