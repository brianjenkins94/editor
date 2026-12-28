// The program as the editor's TypeScript server holds it, edits as they're typed included, read with the server's own
// `ts` (F-67): each file's ways in and its part of the declaration graph, by util's ts-analysis, the engine
// (history-engine.js) served beside this file. It only answers requests, through `typescript.tsserverRequest`:
// `_history.read` is every file whose reading is newer than the extension's, with every file there is now; readings are
// kept here between requests, so an answer costs only what changed. `_types.at` is the type TypeScript gives each of a
// file's ranges, for Insights' hover (F-50). `_history.files`, `_history.fileRename` and `_history.problems`
// are a file's move, and what TypeScript finds in files and their importers, for an agent's language tools (F-117).
export default function init(modules) {
	const ts = modules.typescript;

	// Bundler-proof native dynamic import of the served engine URL from inside the tsserver worker.
	// eslint-disable-next-line no-new-func, ts/no-implied-eval
	const importUrl = new Function("u", "return import(u);");
	let engine;
	let engineError;

	try {
		importUrl(new URL("./history-engine.js", import.meta.url).href).then(function(module) {
			engine = module;
		}).catch(function(error) {
			engineError = String((error?.message) || error);
		});
	} catch (error) {
		engineError = String((error?.message) || error);
	}

	// Each file's reading, by its path relative to the root: { analysis (its `version` the file's), revision }.
	const readings = new Map();
	let revisions = 0;
	let registered = false;

	function read(info, args) {
		if (engine === undefined) {
			return { "ready": false, "error": engineError };
		}

		// (files made or deleted on disk since the last reading: the projects read their files again first)
		if (args.rescan === true) {
			filesChanged(info.project.projectService);
		}

		const root = String(args.root || "/workspace").replace(/\/+$/u, "");
		const known = args.known && typeof args.known === "object"
			? args.known
			: {};
		const files = new Map([
			...engine.sourcesIn(info.project.projectService, root).sources
		].map(function([path, { project, program, source }]) {
			return [
				path,
				{
					"program": program,
					"source": source,
					"version": String(source.version ?? project.getScriptVersion(source.fileName) ?? "")
				}
			];
		}));
		const changed = new Set();

		for (const [path, file] of files) {
			const reading = readings.get(path);

			if (reading === undefined || reading.analysis.version !== file.version) {
				changed.add(path);
			}
		}

		for (const path of readings.keys()) {
			if (!files.has(path)) {
				changed.add(path);
				readings.delete(path);
			}
		}

		// One host per program: names resolve in the program that has the file.
		const hosts = new Map();

		function hostFor(program) {
			let host = hosts.get(program);

			if (host === undefined) {
				host = engine.classicHost(ts, program, function(fileName) {
					return engine.relativeTo(root, fileName);
				});
				hosts.set(program, host);
			}

			return host;
		}

		const answer = {};

		for (const [path, file] of files) {
			const reading = readings.get(path);

			if (engine.stale(reading === undefined
				? undefined
				: reading.analysis, file.version, changed)) {
				let analysis;

				try {
					analysis = engine.analyzeFile(hostFor(file.program), path, file.source, file.source.text, file.version);
				} catch (error) {
					analysis = {
						"version": file.version,
						"ways": [],
						"declarations": {},
						"imports": {},
						"namespaces": {},
						"modules": [],
						"dependsOn": [],
						"error": String((error?.message) || error)
					};
				}

				revisions += 1;
				readings.set(path, { "analysis": analysis, "revision": revisions });
			}

			if (known[path] !== readings.get(path).revision) {
				answer[path] = readings.get(path);
			}
		}

		return {
			"ready": true,
			"files": answer,
			"paths": [
				...files.keys()
			]
		};
	}

	// A rescan (`_history.read`'s `rescan`): files made or deleted on disk, told to the projects (the browser server isn't).
	// Every configured project's root files read again from its tsconfig, at its next update, as the server's own watcher
	// does on a change in a folder it includes (`RootNamesAndUpdate`): a file made joins its project, a deleted one
	// leaves. The program updates as it does for an edit, not from scratch. How many projects were told. With `paths` (files'
	// and folders'), an import of one that was made is looked for again, and of one that's gone, and open files are checked.
	function filesChanged(projectService, args: { "paths"?: string[] } = {}) {
		const paths = new Set(Array.isArray(args.paths)
			? args.paths
			: []);

		// (one open is VS Code's to say, as it's closed)
		for (const info of [
			...projectService.filenameToScriptInfo.values()
		].filter((each) => paths.size > 0 && !each.isScriptOpen() && isUnder(paths, each.fileName))) {
			projectService.onSourceFileChanged(info, projectService.host.fileExists(info.fileName)
				? ts.FileWatcherEventKind.Changed
				: ts.FileWatcherEventKind.Deleted);
		}

		const rootNames = ts.ProgramUpdateLevel === undefined
			? 1
			: ts.ProgramUpdateLevel.RootNamesAndUpdate;
		let told = 0;

		for (const project of projectService.configuredProjects
			? projectService.configuredProjects.values()
			: []) {
			// (the file names come from the parsed config, re-read only when its own update level says so, through its
			// cache of the folders' listings: both, as the server's watcher would on a folder's change)
			const existence = projectService.configFileExistenceInfoCache?.get(project.canonicalConfigFilePath);
			const config = existence?.config;

			if (config !== undefined) {
				if (config.updateLevel === undefined || config.updateLevel < rootNames) {
					config.updateLevel = rootNames;
				}

				if (config.cachedDirectoryStructureHost && typeof config.cachedDirectoryStructureHost.clearCache === "function") {
					config.cachedDirectoryStructureHost.clearCache();
				}
			}

			if (project.pendingUpdateLevel === undefined || project.pendingUpdateLevel < rootNames) {
				project.pendingUpdateLevel = rootNames;
			}

			project.markAsDirty();
			told += 1;

			if (paths.size > 0) {
				lookAgain(project, paths);
				projectService.delayUpdateProjectGraphAndEnsureProjectStructureForOpenFiles(project);
			}
		}

		return { "projects": told };
	}

	// Whether `fileName` (a server's) is one of `paths`, or in one that's a folder.
	function isUnder(paths, fileName) {
		for (let path = workspacePathOf(fileName); path !== ""; path = path.slice(0, path.lastIndexOf("/"))) {
			if (paths.has(path)) {
				return true;
			}
		}

		return false;
	}

	// What `project`'s imports resolved to or missed at `paths`, resolved again at its next update: TypeScript keeps an import
	// it couldn't find until its own watcher says a file came where it looked, and the browser server has none.
	function lookAgain(project, paths) {
		const cache = project.resolutionCache;
		const isTold = (fileName) => isUnder(paths, fileName);
		const missed = [...cache.resolutionsWithFailedLookups].filter((resolution) => (resolution.failedLookupLocations || []).some(isTold));

		// (only by the file they resolved to are resolutions its to drop: these are given one)
		cache.resolvedFileToResolution.set("/missed", new Set(missed));
		cache.invalidateResolutionOfFile("/missed");
		cache.resolvedFileToResolution.delete("/missed");

		for (const file of [
			...cache.resolvedFileToResolution.keys()
		].filter(isTold)) {
			cache.invalidateResolutionOfFile(file);
		}
	}

	// `_history.fileRename`: the edits a file's move makes, its importers' and its own (workbench/agent-tools/code-tools.ts).
	function projectsOf(projectService) {
		return [
			...projectService.configuredProjects
				? projectService.configuredProjects.values()
				: [],
			...projectService.inferredProjects || []
		];
	}

	// The workspace path (`/workspace/…`) a server file name is: the browser server names a file by its URI.
	function workspacePathOf(fileName) {
		const uri = /^\/file\/[^/]+(\/.*)$/u.exec(fileName);

		return uri === null
			? fileName
			: uri[1];
	}

	// What `program`'s server names a workspace path: as its files are named (by URI in the browser, else plainly).
	function serverNameOf(program, path) {
		if (program.getSourceFile(path) !== undefined) {
			return path;
		}

		const named = program.getSourceFiles().find(function(source) {
			return source.fileName.endsWith(path) && workspacePathOf(source.fileName) === path;
		});

		if (named !== undefined) {
			return named.fileName;
		}

		// (a file it hasn't, or one not there yet: named as its other files are)
		const sample = program.getRootFileNames()[0];

		return sample !== undefined && sample !== workspacePathOf(sample)
			? sample.slice(0, sample.length - workspacePathOf(sample).length) + path
			: path;
	}

	// `path` without its `.` and `..`.
	function resolved(path) {
		const parts = [];

		for (const part of path.split("/")) {
			if (part === "..") {
				parts.pop();
			} else if (part !== "." && part !== "") {
				parts.push(part);
			}
		}

		return "/" + parts.join("/");
	}

	// `target` as `folder` imports it: relative, starting with a dot.
	function relativeFrom(folder, target) {
		const from = folder.split("/");
		const to = target.split("/");
		let same = 0;

		while (same < from.length && same < to.length && from[same] === to[same]) {
			same += 1;
		}

		const up = "../".repeat(from.length - same);

		return (up === ""
			? "./"
			: up) + to.slice(same).join("/");
	}

	// What an import of `target`, written as `written` (a path), leaves off its end or says otherwise: an extension, an
	// index, or .js for .ts.
	function writtenAs(target, written) {
		const [, stem, extension] = /^(.*?)((?:\.d)?\.[cm]?[jt]sx?|\.json)?$/u.exec(target);

		return function(moved) {
			if (written === target) {
				return moved;
			}

			const [, to] = /^(.*?)((?:\.d)?\.[cm]?[jt]sx?|\.json)?$/u.exec(moved);

			if (written === stem) {
				return to;
			}

			return stem === written + "/index"
				? to.replace(/\/index$/u, "")
				: to + (extension === undefined
					? ""
					: written.slice(stem.length));
		};
	}

	// What moving `from` to `to` (workspace paths, a file's or a folder's) changes in the code: every relative import of it
	// in each project, and its own, as each file's spans and their new text. Asked before the move. The program knows
	// already which file each import is; TypeScript's own `getEditsForFileRename` asks the disk again, 43 s for this
	// repository.
	function fileRename(projectService, args) {
		const { from, to } = args;
		const edits = new Map();
		const movedTo = (path) => (path === from || path.startsWith(from + "/")
			? to + path.slice(from.length)
			: path);

		for (const project of projectsOf(projectService)) {
			const program = project.getLanguageService().getProgram();

			for (const source of program === undefined
				? []
				: program.getSourceFiles()) {
				const path = workspacePathOf(source.fileName);

				if (path.includes("/node_modules/") || edits.has(path)) {
					continue;
				}

				const folder = path.slice(0, path.lastIndexOf("/"));
				const goes = movedTo(path);
				const changes = [];

				for (const specifier of source.imports || []) {
					const found = program.getResolvedModuleFromModuleSpecifier(specifier, source);

					if (!specifier.text.startsWith(".") || found === undefined || found.resolvedModule === undefined) {
						continue;
					}

					const target = workspacePathOf(found.resolvedModule.resolvedFileName);

					if (movedTo(target) === target && goes === path) {
						continue;
					}

					const text = relativeFrom(goes.slice(0, goes.lastIndexOf("/")), writtenAs(target, resolved(folder + "/" + specifier.text))(movedTo(target)));

					if (text !== specifier.text) {
						changes.push({ "start": specifier.getStart(source) + 1, "length": specifier.text.length, "text": text });
					}
				}

				if (changes.length > 0) {
					edits.set(path, changes);
				}
			}
		}

		return {
			"edits": [...edits].map(function([file, changes]) {
				return { "file": file, "changes": changes };
			})
		};
	}

	// `_history.held`: the projects holding `path` (a workspace path), each made from a tsconfig.json or not: a file read before its
	// project is belongs to one made up for it alone.
	function heldBy(projectService, args) {
		return {
			"projects": projectsOf(projectService).flatMap(function(project) {
				const program = project.getLanguageService().getProgram();

				return program !== undefined && program.getSourceFiles().some((source) => workspacePathOf(source.fileName) === args.path)
					? [
							{ "configured": project.projectKind === ts.server.ProjectKind.Configured }
						]
					: [];
			})
		};
	}

	// `program` as it was with `texts` (an earlier text by workspace path, empty for a file that wasn't there yet): every
	// other file is the one it has, read and bound already, and so is every import it had.
	function programBefore(project, program, texts) {
		const earlier = new Map(Object.entries(texts).map(([path, text]) => [
			serverNameOf(program, path),
			text
		]));
		const had = (source, name) => {
			const specifier = source === undefined
				? undefined
				: (source.imports || []).find((each) => each.text === name);
			const found = specifier === undefined
				? undefined
				: program.getResolvedModuleFromModuleSpecifier(specifier, source);

			return found === undefined || found.resolvedModule === undefined
				? undefined
				: found;
		};

		const host = {
			"getSourceFile": (fileName, options) => (earlier.has(fileName)
				? ts.createSourceFile(fileName, earlier.get(fileName), options)
				: program.getSourceFile(fileName)),
			"fileExists": (fileName) => earlier.has(fileName) || program.getSourceFile(fileName) !== undefined || project.fileExists(fileName),
			"directoryExists": (folder) => [
				...earlier.keys()
			].some((fileName) => fileName.startsWith(folder + "/")) || project.directoryExists(folder),
			"readFile": (fileName) => earlier.get(fileName) ?? project.readFile(fileName),
			"realpath": (path) => (earlier.has(path)
				? path
				: project.realpath(path)),
			"getDirectories": (folder) => project.getDirectories(folder),
			"getCurrentDirectory": () => project.getCurrentDirectory(),
			"getDefaultLibFileName": () => project.getDefaultLibFileName(),
			"useCaseSensitiveFileNames": () => project.useCaseSensitiveFileNames(),
			"getCanonicalFileName": (fileName) => (project.useCaseSensitiveFileNames()
				? fileName
				: fileName.toLowerCase()),
			"getNewLine": () => "\n",
			"writeFile": () => undefined,
			// (an import that found nothing may be of a file deleted since)
			"hasInvalidatedResolutions": function(path) {
				const source = program.getSourceFileByPath(path);

				return source !== undefined && !source.fileName.includes("/node_modules/") && (source.imports || []).some((each) => each.text.startsWith(".") && had(source, each.text) === undefined);
			},
			"resolveModuleNameLiterals": (literals, containing, _redirected, options) => literals.map(({ text }) => had(program.getSourceFile(containing), text) ?? ts.resolveModuleName(text, containing, options, host))
		};

		return ts.createProgram({
			"rootNames": program.getRootFileNames(),
			"options": program.getCompilerOptions(),
			"host": host,
			"oldProgram": program
		});
	}

	// (what a project's earlier texts said, by file: only the answers, as a second program held on to is as big as the first)
	const answeredBefore = new WeakMap();

	// What was found in `fileNames` with the earlier texts. Checking them takes 16 s in this repository, and nothing
	// typed in the files changed moves it: it's asked again once those texts, the options or another file have.
	function problemsBefore(project, texts, fileNames) {
		const program = project.getLanguageService().getProgram();
		const options = program.getCompilerOptions();
		const as = JSON.stringify([
			texts,
			program.getSourceFiles().filter((source) => texts[workspacePathOf(source.fileName)] === undefined).map((source) => [source.fileName, source.version])
		]);
		let kept = answeredBefore.get(project);

		if (kept === undefined || kept.as !== as || kept.options !== options) {
			kept = { "as": as, "options": options, "found": new Map() };
			answeredBefore.set(project, kept);
		}

		const { found } = kept;
		const left = fileNames.filter((fileName) => !found.has(fileName));
		const earlier = left.length === 0
			? undefined
			: programBefore(project, program, texts);

		for (const fileName of left) {
			const source = earlier.getSourceFile(fileName);

			found.set(fileName, source === undefined
				? []
				: [
						...earlier.getSyntacticDiagnostics(source),
						...earlier.getSemanticDiagnostics(source)
					].map(said(workspacePathOf(fileName), source)));
		}

		return fileNames.flatMap((fileName) => found.get(fileName));
	}

	// What TypeScript says of `path`, whose text is `source`'s, as `_history.problems` gives it.
	function said(path, source) {
		return function(diagnostic) {
			const at = source.getLineAndCharacterOfPosition(diagnostic.start || 0);

			return {
				"file": path,
				"line": at.line + 1,
				"column": at.character + 1,
				"code": diagnostic.code,
				"severity": ts.DiagnosticCategory[diagnostic.category].toLowerCase(),
				"message": ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")
			};
		};
	}

	// `_history.problems`: what TypeScript finds in `paths` (workspace paths) and in the workspace's files importing them, in
	// the first project holding each, `limit` files at most. None has to be open. With `texts`, what it'd find in the same
	// files had those paths still said that (`before`), and which of `paths` and `gone` each importer imports (`importing`).
	function problemsOf(projectService, args) {
		const paths = new Set(Array.isArray(args.paths)
			? args.paths
			: []);
		// (deleted: what imports one finds nothing there, or, while VS Code still holds it open, what was)
		const gone = new Set(Array.isArray(args.gone)
			? args.gone
			: []);
		const found = new Map();
		const importing = new Map();
		const lost = new Map();

		for (const project of projectsOf(projectService)) {
			const program = project.getLanguageService().getProgram();

			for (const source of program === undefined
				? []
				: program.getSourceFiles()) {
				const path = workspacePathOf(source.fileName);

				if (source.isDeclarationFile || path.includes("/node_modules/") || gone.has(path) || found.has(path) || importing.has(path)) {
					continue;
				}

				const targets = (source.imports || []).map((specifier) => [
					specifier,
					program.getResolvedModuleFromModuleSpecifier(specifier, source)
				]).filter(([, target]) => target !== undefined);

				lost.set(path, targets.filter(([, { resolvedModule }]) => resolvedModule !== undefined && gone.has(workspacePathOf(resolvedModule.resolvedFileName))).map(([specifier]) => specifier));

				if (paths.has(path)) {
					found.set(path, { "project": project, "source": source });

					continue;
				}

				const imports = new Set(targets.flatMap(([, { resolvedModule, failedLookupLocations = [] }]) => (resolvedModule === undefined
					? gone.size > 0
						? failedLookupLocations
						: []
					: [resolvedModule.resolvedFileName])).map(workspacePathOf).filter((each) => paths.has(each) || gone.has(each)));

				if (imports.size > 0) {
					importing.set(path, {
						"project": project,
						"source": source,
						"imports": [...imports]
					});
				}
			}
		}

		const wanted = [
			...found,
			...importing
		];
		const checked = wanted.slice(0, args.limit);

		return {
			"problems": checked.flatMap(function([path, { project, source }]) {
				const service = project.getLanguageService();
				const missing = lost.get(path).map((specifier) => ({
					"start": specifier.getStart(source),
					"code": 2307,
					"category": ts.DiagnosticCategory.Error,
					"messageText": `Cannot find module '${specifier.text}': its file was deleted.`
				}));

				return [
					...missing,
					...service.getSyntacticDiagnostics(source.fileName),
					...service.getSemanticDiagnostics(source.fileName)
				].map(said(path, source));
			}),
			...args.texts === undefined
				? {}
				: {
						"before": [
							...Map.groupBy(checked, ([, { project }]) => project)
						].flatMap(([project, held]) => problemsBefore(project, args.texts, held.map(([, { source }]) => source.fileName))),
						"importing": Object.fromEntries([...importing].map(([path, { imports }]) => [path, imports]))
					},
			"checked": checked.map(([path]) => path),
			"unchecked": [
				...wanted.slice(args.limit).map(([path]) => path),
				...[...paths].filter((path) => !found.has(path))
			]
		};
	}

	// `_types.at`: the type TypeScript gives each of `ranges` (offsets) in `path` (a workspace path), as it says it, or null
	// where no node has that range — what a hover of runtime evidence shows beside the kinds runs saw (extensions/insights).
	// With `tested`, an optional chain's or a `??`'s tested side (`a` of `a?.b`, `a?.()`, `a ?? b`): what its `?.` or `??`
	// is about. From the first project holding the file.
	function typesAt(projectService, args) {
		const path = typeof args.path === "string"
			? args.path
			: "";
		const ranges = Array.isArray(args.ranges)
			? args.ranges
			: [];
		const tested = args.tested === true;

		for (const project of projectsOf(projectService)) {
			const program = project.getLanguageService().getProgram();
			const source = program === undefined
				? undefined
				: program.getSourceFile(serverNameOf(program, path));

			if (source !== undefined) {
				const checker = program.getTypeChecker();

				return {
					"types": ranges.map(function(range) {
						return typeAt(checker, source, range, tested);
					})
				};
			}
		}

		return {
			"types": ranges.map(function() {
				return null;
			})
		};
	}

	// The type of the outermost node in `source` with exactly `range` (an expression, not a token inside it), or of its
	// tested side (`tested`), or null.
	function typeAt(checker, source, range, tested) {
		let found;

		function visit(node) {
			if (found !== undefined || node.getStart(source) > range.start || node.getEnd() < range.end) {
				return;
			}

			if (node.getStart(source) === range.start && node.getEnd() === range.end) {
				found = node;

				return;
			}

			ts.forEachChild(node, visit);
		}

		ts.forEachChild(source, visit);

		if (found !== undefined && tested) {
			if (found.questionDotToken !== undefined && found.expression !== undefined) {
				found = found.expression;
			} else if (ts.isBinaryExpression(found) && found.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
				found = found.left;
			}
		}

		return found === undefined
			? null
			: checker.typeToString(checker.getTypeAtLocation(found), undefined, ts.TypeFormatFlags.NoTruncation);
	}

	return {
		"create": function(info) {
			if (!registered && info.session !== undefined && typeof info.session.addProtocolHandler === "function") {
				registered = true;
				info.session.addProtocolHandler("_history.read", function(request) {
					return {
						"response": read(info, (request?.arguments) || {}),
						"responseRequired": true
					};
				});

				// (a failure is answered, not thrown: the server's own error says only that one happened)
				function answer(command, handler) {
					info.session.addProtocolHandler(command, function(request) {
						let response;

						try {
							response = handler(info.project.projectService, (request?.arguments) || {});
						} catch (error) {
							response = {
								"error": String((error?.stack) || error)
							};
						}

						return { "response": response, "responseRequired": true };
					});
				}

				// Files made or deleted since: told to the projects (`filesChanged`), as a refactoring wants every file it touches held.
				answer("_history.files", filesChanged);
				answer("_history.fileRename", fileRename);
				answer("_history.held", heldBy);
				answer("_history.problems", problemsOf);
				answer("_types.at", typesAt);
			}

			return info.languageService;
		}
	};
}
