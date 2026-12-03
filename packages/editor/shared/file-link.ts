export interface Place { "line": number; "column"?: number }

export interface FileLink { "path": string; "start"?: Place; "end"?: Place }

const LINK = /^#\/(?<path>.+?)(?::(?<line>\d+)(?::(?<column>\d+))?(?:-(?<endLine>\d+)(?::(?<endColumn>\d+))?)?)?$/u;

function place(line?: string, column?: string): Place | undefined {
	return line === undefined || Number(line) < 1
		? undefined
		: {
				"line": Number(line),
				...column === undefined || Number(column) < 1
					? {}
					: {
							"column": Number(column)
						}
			};
}

export function parseFileLink(hash: string): FileLink | undefined {
	const groups = LINK.exec(hash)?.groups;

	if (groups === undefined) {
		return undefined;
	}

	let path: string;

	try {
		path = groups.path.split("/").map((segment) => decodeURIComponent(segment)).join("/");
	} catch {
		return undefined;
	}

	if (path === "" || path.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
		return undefined;
	}

	const start = place(groups.line, groups.column);
	const end = start === undefined
		? undefined
		: place(groups.endLine, groups.endColumn);

	return {
		"path": path,
		...start === undefined
			? {}
			: { "start": start },
		...end === undefined
			? {}
			: { "end": end }
	};
}

function at({ line, column }: Place): string {
	return column === undefined
		? String(line)
		: `${String(line)}:${String(column)}`;
}

export function fileLinkHash({ path, start, end }: FileLink): string {
	const encoded = path.split("/").map((segment) => encodeURIComponent(segment)).join("/");

	if (start === undefined) {
		return `#/${encoded}`;
	}

	return `#/${encoded}:${at(start)}${end === undefined || (end.line === start.line && end.column === start.column)
		? ""
		: `-${at(end)}`}`;
}

export function linkOfSelection(path: string, selection: { "start": { "line": number; "character": number }; "end": { "line": number; "character": number } }, lineLength: (line: number) => number): FileLink {
	const { start, end } = selection;

	if (start.line === end.line && start.character === end.character) {
		return {
			"path": path,
			"start": {
				"line": start.line + 1,
				...start.character === 0
					? {}
					: { "column": start.character + 1 }
			}
		};
	}

	const lastLine = end.character === 0 && end.line > start.line
		? end.line - 1
		: end.line;
	const wholeLines = start.character === 0 && (end.character === 0
		? end.line > start.line
		: end.character >= lineLength(end.line));

	if (wholeLines) {
		return {
			"path": path,
			"start": { "line": start.line + 1 },
			...lastLine === start.line
				? {}
				: {
						"end": { "line": lastLine + 1 }
					}
		};
	}

	return {
		"path": path,
		"start": { "line": start.line + 1, "column": start.character + 1 },
		"end": { "line": end.line + 1, "column": end.character + 1 }
	};
}
