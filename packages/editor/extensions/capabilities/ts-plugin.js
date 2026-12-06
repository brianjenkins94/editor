// The capability findings, answered from the trees the editor's TypeScript server already holds, with its own `ts` and
// checker (F-61). It only answers requests, through `typescript.tsserverRequest`: what it finds is the engine's
// (engine.ts), served beside it, and the extension shows it (findings.ts). `_capabilities.findings` is a file's findings;
// `_capabilities.surface` is every source file's import surface, for the dependency baseline.
export default function init(modules) {
	const ts = modules.typescript;

	// Bundler-proof native dynamic import of the served (http) engine URLs from inside the tsserver worker.
	// eslint-disable-next-line no-new-func
	const importUrl = new Function("u", "return import(u);");

	let engineUrl;
	let engine;
	let engineError;

	function loadEngine() {
		if (engineUrl === undefined || engine !== undefined || engineError !== undefined) {
			return;
		}

		importUrl(engineUrl).then(function(module) {
			engine = module;
		}).catch(function(error) {
			engineError = String((error && error.message) || error);
		});
	}

	function applyConfig(config) {
		if (config && typeof config.engineUrl === "string" && config.engineUrl !== "") {
			engineUrl = config.engineUrl;
			loadEngine();
		}
	}

	// The engine is served next to this plugin, so it's found from this module's own URL.
	try {
		engineUrl = new URL("./capabilities-engine.js", import.meta.url).href;
		loadEngine();
	} catch (error) { /* configurePlugin names it instead */ }

	function fileOf(info, request) {
		const file = request && request.arguments && typeof request.arguments.file === "string"
			? request.arguments.file
			: "";
		const path = ts.server !== undefined && typeof ts.server.toNormalizedPath === "function"
			? ts.server.toNormalizedPath(file)
			: file;
		const project = info.project.projectService.getDefaultProjectForFile(path, false) || info.project;
		const program = project.getLanguageService().getProgram();

		return {
			"path": path,
			"program": program,
			"sourceFile": program === undefined
				? undefined
				: program.getSourceFile(path)
		};
	}

	let registered = false;

	/**
	 * A server file name as a path relative to `root`, or undefined for one that isn't the workspace's own source. In the
	 * browser the server names a file by its URI — `/<scheme>/<authority>/<path>` (`/file/ts-nul-authority/workspace/…`;
	 * Source Control's HEAD copies are `/git-head/…`) — and only the `file` scheme is the workspace; a desktop server's
	 * names are plain paths. (As the history plugin reads them.)
	 */
	function relativeTo(root, fileName) {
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

	/** Every source file in `root` the server's programs hold — each once (the first project that has it) — with its
	 *  import surface (engine.surface): the workspace's own code's use of its dependencies. Not ready until the engine is. */
	function surfaces(projectService, root) {
		if (engine === undefined) {
			return { "ready": false, "error": engineError };
		}

		const files = {};
		const projects = [
			...(projectService.configuredProjects
				? projectService.configuredProjects.values()
				: []),
			...(projectService.inferredProjects || [])
		];

		for (const project of projects) {
			const program = project.getLanguageService().getProgram();

			for (const source of program === undefined
				? []
				: program.getSourceFiles()) {
				const path = relativeTo(root, source.fileName);

				if (path !== undefined && !source.isDeclarationFile && files[path] === undefined) {
					try {
						files[path] = engine.surface(ts, source);
					} catch (error) { /* a file it can't read: no surface of it */ }
				}
			}
		}

		return { "ready": projects.length > 0, "files": files };
	}

	function registerRequests(info) {
		if (registered || info.session === undefined || typeof info.session.addProtocolHandler !== "function") {
			return;
		}

		registered = true;

		// `_capabilities.surface`: every source file's import surface, for the baseline's `consumer` (baseline.ts).
		info.session.addProtocolHandler("_capabilities.surface", function(request) {
			const args = (request && request.arguments) || {};

			return {
				"response": surfaces(info.project.projectService, String(args.root || "/workspace").replace(/\/+$/u, "")),
				"responseRequired": true
			};
		});
		// `_capabilities.findings`: a file's capability findings, for the extension to show (findings.ts).
		info.session.addProtocolHandler("_capabilities.findings", function(request) {
			const at = fileOf(info, request);

			if (engine === undefined || at.sourceFile === undefined) {
				return {
					"response": {
						"ready": false,
						...engineError === undefined
							? {}
							: { "error": engineError }
					},
					"responseRequired": true
				};
			}

			return {
				"response": {
					"ready": true,
					"findings": engine.findings(ts, at.sourceFile, at.program, [])
				},
				"responseRequired": true
			};
		});
	}

	return {
		"create": function(info) {
			applyConfig(info.config);
			registerRequests(info);

			return info.languageService;
		},
		"onConfigurationChanged": applyConfig
	};
}
