// A server file name as a path relative to `root`, or undefined for one that isn't the workspace's own source. In the
// browser the server names a file by its URI — `/<scheme>/<authority>/<path>` (`/file/ts-nul-authority/workspace/…`;
// Source Control's HEAD copies are `/git-head/…`) — and only the `file` scheme is the workspace; a desktop server's
// names are plain paths.
export function relativeTo(root: string, fileName: string): string | undefined {
	const uri = /^\/([a-z][a-z0-9+.-]*)\/([^/]+)(\/.*)$/u.exec(fileName);
	let path = fileName;

	if (uri !== null) {
		path = uri[1] === "file"
			? uri[3]
			: undefined;
	}

	return path !== undefined && path.startsWith(root + "/") && !path.includes("/node_modules/")
		? path.slice(root.length + 1)
		: undefined;
}

// Each source file in `root` the server's programs hold, by its path relative to the root, once (the first project
// that has it), with its program and project; and how many projects there are.
export function sourcesIn(projectService, root: string) {
	const sources = new Map();
	const projects = [
		...projectService.configuredProjects
			? projectService.configuredProjects.values()
			: [],
		...projectService.inferredProjects ?? []
	];

	for (const project of projects) {
		const program = project.getLanguageService().getProgram();

		for (const source of program?.getSourceFiles() ?? []) {
			const path = relativeTo(root, source.fileName);

			if (path !== undefined && !source.isDeclarationFile && !sources.has(path)) {
				sources.set(path, { "project": project, "program": program, "source": source });
			}
		}
	}

	return { "sources": sources, "projects": projects.length };
}
