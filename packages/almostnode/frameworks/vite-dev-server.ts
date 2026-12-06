/**
 * ViteDevServer - Vite-compatible dev server for browser environment
 * Serves files from VirtualFS with JSX/TypeScript transformation
 */

import type { DevServerOptions, HMRUpdate, ResponseData } from "../dev-server";
import type { VirtualFS } from "../virtual-fs";
import { ESBUILD_WASM_BINARY_CDN, ESBUILD_WASM_ESM_CDN, REACT_CDN, REACT_DOM_CDN, REACT_REFRESH_CDN } from "../config/cdn";
import { DevServer } from "../dev-server";
import { Buffer } from "../shims/stream";
import { simpleHash } from "../utils/hash";
import { addReactRefresh } from "./code-transforms";

// Check if we're in a real browser environment (not jsdom or Node.js)
// jsdom has window but doesn't have ServiceWorker or SharedArrayBuffer
const isBrowser = typeof window !== "undefined"
	&& typeof window.navigator !== "undefined"
	&& "serviceWorker" in window.navigator;

// Window.__esbuild type is declared in src/types/external.d.ts

/**
 * Initialize esbuild-wasm for browser transforms
 * Uses window-level singleton to prevent "Cannot call initialize more than once" errors
 */
async function initEsbuild(): Promise<void> {
	if (!isBrowser) {
		return;
	}

  // Check if already initialized (survives HMR)
	if (window.__esbuild) {
		return;
	}

  // Check if initialization is in progress
	if (window.__esbuildInitPromise !== undefined) {
		return window.__esbuildInitPromise;
	}

	window.__esbuildInitPromise = (async () => {
		try {
			const mod = await import(
        /* @vite-ignore */
				ESBUILD_WASM_ESM_CDN
			);

			const esbuildMod = mod.default || mod;

			try {
				await esbuildMod.initialize({
					"wasmURL": ESBUILD_WASM_BINARY_CDN
				});
				console.log("[ViteDevServer] esbuild-wasm initialized");
			} catch (initError) {
        // If esbuild is already initialized (e.g., from a previous HMR cycle),
        // the WASM is still loaded and the module is usable
				if (initError instanceof Error && initError.message.includes("Cannot call \"initialize\" more than once")) {
					console.log("[ViteDevServer] esbuild-wasm already initialized, reusing");
				} else {
					throw initError;
				}
			}

			window.__esbuild = esbuildMod;
		} catch (error) {
			console.error("[ViteDevServer] Failed to initialize esbuild:", error);
			window.__esbuildInitPromise = undefined;
			throw error;
		}
	})();

	return window.__esbuildInitPromise;
}

/**
 * Get the esbuild instance (after initialization)
 */
function getEsbuild(): typeof import("esbuild-wasm") | undefined {
	return isBrowser ? window.__esbuild : undefined;
}

/**
 * Transform JSX/TS code to browser-compatible JavaScript
 */
async function transformCode(code: string, filename: string): Promise<string> {
	if (!isBrowser) {
      // In test environment, just return code as-is
		return code;
	}

    // Initialize esbuild if needed
	await initEsbuild();

	const esbuild = getEsbuild();

	if (!esbuild) {
		throw new Error("esbuild not available");
	}

    // Determine loader based on extension
	let loader: "js" | "jsx" | "ts" | "tsx" = "js";

	if (filename.endsWith(".jsx")) {
		loader = "jsx";
	} else if (filename.endsWith(".tsx")) {
		loader = "tsx";
	} else if (filename.endsWith(".ts")) {
		loader = "ts";
	}

	const result = await esbuild.transform(code, {
		"loader": loader,
		"format": "esm", // Keep as ES modules for browser
		"target": "esnext",
		"jsx": "automatic", // Use React 17+ automatic runtime
		"jsxImportSource": "react",
		"sourcemap": "inline",
		"sourcefile": filename
	});

    // Add React Refresh registration for JSX/TSX files
	if (/\.(?:jsx|tsx)$/u.test(filename)) {
		return addReactRefresh(result.code, filename);
	}

	return result.code;
}

/**
 * Check if a file needs transformation
 */
function needsTransform(path: string): boolean {
	return /\.(?:jsx|tsx|ts)$/u.test(path);
}

export interface ViteDevServerOptions extends DevServerOptions {
  /**
   * Enable JSX transformation (default: true)
   */
	"jsx"?: boolean;

  /**
   * JSX factory function (default: 'React.createElement')
   */
	"jsxFactory"?: string;

  /**
   * JSX fragment function (default: 'React.Fragment')
   */
	"jsxFragment"?: string;

  /**
   * Auto-inject React import for JSX files (default: true)
   */
	"jsxAutoImport"?: boolean;

	// The editor's: compiles a module to what the page loads, in place of esbuild, as instrumented to count what it runs.
	"compile"?: (code: string, filePath: string) => Promise<string>;

	// The editor's: where a page's bare imports load from, in its import map, past React's defaults.
	"imports"?: () => Record<string, string>;
}

/**
 * React Refresh preamble - MUST run before React is loaded
 * This script is blocking to ensure injectIntoGlobalHook runs first
 */
// eslint-disable-next-line webawesome/no-html-in-strings -- it's served to the preview page, not the editor's UI
const REACT_REFRESH_PREAMBLE = `
<script type="module">
// Block until React Refresh is loaded and initialized
// This MUST happen before React is imported
const RefreshRuntime = await import('${REACT_REFRESH_CDN}').then(m => m.default || m);

// Hook into React BEFORE it's loaded
RefreshRuntime.injectIntoGlobalHook(window);
window.$RefreshRuntime$ = RefreshRuntime;

// Track registrations for debugging
window.$RefreshRegCount$ = 0;

// Register function called by transformed modules
window.$RefreshReg$ = (type, id) => {
  window.$RefreshRegCount$++;
  RefreshRuntime.register(type, id);
};

// Signature function (simplified - always returns identity)
window.$RefreshSig$ = () => (type) => type;

console.log('[HMR] React Refresh initialized');
</script>
`;

/**
 * HMR client script injected into index.html
 * Implements the import.meta.hot API and handles HMR updates
 */
// eslint-disable-next-line webawesome/no-html-in-strings -- it's served to the preview page, not the editor's UI
const HMR_CLIENT_SCRIPT = `
<script type="module">
(function() {
  // Track hot modules and their callbacks
  const hotModules = new Map();
  const pendingUpdates = new Map();

  // Implement import.meta.hot API (Vite-compatible)
  window.__vite_hot_context__ = function createHotContext(ownerPath) {
    // Return existing context if already created
    if (hotModules.has(ownerPath)) {
      return hotModules.get(ownerPath);
    }

    const hot = {
      // Persisted data between updates
      data: {},

      // Accept self-updates
      accept(callback) {
        hot._accepted = true;
        hot._acceptCallback = callback;
      },

      // Cleanup before update
      dispose(callback) {
        hot._disposeCallback = callback;
      },

      // Force full reload
      invalidate() {
        location.reload();
      },

      // Prune callback (called when module is no longer imported)
      prune(callback) {
        hot._pruneCallback = callback;
      },

      // Event handlers (not implemented)
      on(event, cb) {},
      off(event, cb) {},
      send(event, data) {},

      // Internal callbacks
      _acceptCallback: null,
      _disposeCallback: null,
      _pruneCallback: null,
    };

    hotModules.set(ownerPath, hot);
    return hot;
  };

  // Listen for HMR updates via postMessage (works with sandboxed iframes)
  window.addEventListener('message', async (event) => {
    // Filter for HMR messages only
    if (!event.data || event.data.channel !== 'vite-hmr') return;
    const { type, path, timestamp } = event.data;

    if (type === 'update') {
      console.log('[HMR] Update:', path);

      if (path.endsWith('.css')) {
        // CSS hot reload - update stylesheet href
        const links = document.querySelectorAll('link[rel="stylesheet"]');
        links.forEach(link => {
          const href = link.getAttribute('href');
          if (href && href.includes(path.replace(/^\\//, ''))) {
            link.href = href.split('?')[0] + '?t=' + timestamp;
          }
        });

        // Also update any injected style tags
        const styles = document.querySelectorAll('style[data-vite-dev-id]');
        styles.forEach(style => {
          const id = style.getAttribute('data-vite-dev-id');
          if (id && id.includes(path.replace(/^\\//, ''))) {
            // Re-import the CSS module to get updated styles
            import(path + '?t=' + timestamp).catch(() => {});
          }
        });
      } else if (path.match(/\\.(jsx?|tsx?)$/)) {
        // JS/JSX hot reload with React Refresh
        await handleJSUpdate(path, timestamp);
      }
    } else if (type === 'full-reload') {
      console.log('[HMR] Full reload');
      location.reload();
    }
  });

  // Handle JS/JSX module updates
  async function handleJSUpdate(path, timestamp) {
    // Normalize path to match module keys
    const normalizedPath = path.startsWith('/') ? path : '/' + path;
    const hot = hotModules.get(normalizedPath);

    try {
      // Call dispose callback if registered
      if (hot && hot._disposeCallback) {
        hot._disposeCallback(hot.data);
      }

      // (a module that doesn't accept its update reloads the page: run again in place, it would run beside what it
      // did the first time, its listeners and timers still going)
      if (!hot || !hot._accepted) {
        console.log("[HMR] " + normalizedPath + " doesn't accept updates, reloading page");
        location.reload();
        return;
      }

      // Enqueue React Refresh (batches multiple updates)
      if (window.$RefreshRuntime$) {
        pendingUpdates.set(normalizedPath, timestamp);

        // Schedule refresh after a short delay to batch updates
        if (pendingUpdates.size === 1) {
          setTimeout(async () => {
            try {
              // Re-import all pending modules
              for (const [modulePath, ts] of pendingUpdates) {
                const moduleUrl = '.' + modulePath + '?t=' + ts;
                await import(moduleUrl);
              }

              // Perform React Refresh
              window.$RefreshRuntime$.performReactRefresh();
              console.log('[HMR] Updated', pendingUpdates.size, 'module(s)');

              pendingUpdates.clear();
            } catch (error) {
              console.error('[HMR] Failed to apply update:', error);
              pendingUpdates.clear();
              location.reload();
            }
          }, 30);
        }
      } else {
        // No React Refresh available, fall back to page reload
        console.log('[HMR] React Refresh not available, reloading page');
        location.reload();
      }
    } catch (error) {
      console.error('[HMR] Update failed:', error);
      location.reload();
    }
  }

  console.log('[HMR] Client ready with React Refresh support');
})();
</script>
`;

export class ViteDevServer extends DevServer {
	private watcherCleanup: (() => void) | null = null;
	private hmrTargetWindow: Window | null = null;
	private readonly transformCache = new Map<string, { "code": string; "hash": string }>();
	private readonly compile: ViteDevServerOptions["compile"];
	private readonly imports: ViteDevServerOptions["imports"];

	public constructor(vfs: VirtualFS | undefined, options: ViteDevServerOptions) {
		super(vfs, options);
		this.compile = options.compile;
		this.imports = options.imports;
	}

  /**
   * Set the target window for HMR updates (typically iframe.contentWindow)
   * This enables HMR to work with sandboxed iframes via postMessage
   */
	public setHMRTarget(targetWindow: Window): void {
		this.hmrTargetWindow = targetWindow;
	}

	// The editor's: a file whose compile changed while its text didn't (a breakpoint set in it) compiles again, and its
	// page reloads to run it from the start: a module run again in place runs beside what it did the first time.
	public recompile(filePath: string, path: string): void {
		this.transformCache.delete(filePath);
		this.notify({
			"type": "full-reload",
			"path": path,
			"timestamp": Date.now()
		});
	}

  /**
   * Handle an incoming HTTP request
   */
	public async handleRequest(
		method: string,
		url: string,
		headers: Record<string, string>,
		body?: Buffer
	): Promise<ResponseData> {
    // Parse URL
		const urlObj = new URL(url, "http://localhost");
		let { pathname } = urlObj;

    // Handle root path - serve index.html
		if (pathname === "/") {
			pathname = "/index.html";
		}

    // Resolve the full path
		let filePath = this.resolvePath(pathname);

    // Check if file exists
		if (!this.exists(filePath)) {
      // Try with .html extension
			if (this.exists(filePath + ".html")) {
				return this.serveFile(filePath + ".html");
			}

			// An extensionless import ("./said" for "./said.ts", or a folder for its index): TypeScript's imports leave out
			// the source's extension. What's served is decided by `pathname` below, so it takes the suffix too.
			const suffix = this.resolveExtensionSuffix(filePath);

			if (suffix !== undefined) {
				filePath += suffix;
				pathname += suffix;
			} else if (this.isDirectory(filePath) && this.exists(filePath + "/index.html")) {
				return this.serveFile(filePath + "/index.html");
			} else {
				return this.notFound(pathname);
			}
		}

    // If it's a directory, redirect to index.html
		if (this.isDirectory(filePath)) {
			if (this.exists(filePath + "/index.html")) {
				return this.serveFile(filePath + "/index.html");
			}

			return this.notFound(pathname);
		}

    // Check if file needs transformation (JSX/TS)
		if (needsTransform(pathname)) {
			return this.transformAndServe(filePath, pathname);
		}

    // Check if CSS is being imported as a module (needs to be converted to JS)
    // In browser context with ES modules, CSS imports need to be served as JS
		if (pathname.endsWith(".css")) {
      // Check various header formats for sec-fetch-dest
			const secFetchDest =
				headers["sec-fetch-dest"]
				|| headers["Sec-Fetch-Dest"]
				|| headers["SEC-FETCH-DEST"]
				|| "";

      // In browser, serve CSS as module when:
      // 1. Requested as a script (sec-fetch-dest: script)
      // 2. Empty dest (sec-fetch-dest: empty) - fetch() calls
      // 3. No sec-fetch-dest but in browser context - assume module import
			const isModuleImport =
				secFetchDest === "script"
				|| secFetchDest === "empty"
				|| (isBrowser && secFetchDest === "");

			if (isModuleImport) {
				return this.serveCssAsModule(filePath);
			}

      // Otherwise serve as regular CSS (e.g., <link> tags with sec-fetch-dest: style)
			return this.serveFile(filePath);
		}

    // Check if it's HTML that needs HMR client injection
		if (pathname.endsWith(".html")) {
			return this.serveHtmlWithHMR(filePath);
		}

    // Serve static file
		return this.serveFile(filePath);
	}

  /**
   * Start file watching for HMR
   */
	public startWatching(): void {
    // Watch /src directory for changes
		const srcPath = this.root === "/"
			? "/src"
			: `${this.root}/src`;

		try {
			const watcher = this.vfs.watch(srcPath, { "recursive": true }, (eventType, filename) => {
				if (eventType === "change" && filename) {
					const fullPath = filename.startsWith("/")
						? filename
						: `${srcPath}/${filename}`;

					this.notifyChange(fullPath);
				}
			});

			this.watcherCleanup = () => {
				watcher.close();
			};
		} catch (error) {
			console.warn("[ViteDevServer] Could not watch /src directory:", error);
		}

    // Also watch for CSS files in root
		try {
			const rootWatcher = this.vfs.watch(this.root, { "recursive": false }, (eventType, filename) => {
				if (eventType === "change" && filename?.endsWith(".css")) {
					this.notifyChange(`${this.root}/${filename}`);
				}
			});

			const originalCleanup = this.watcherCleanup;

			this.watcherCleanup = () => {
				originalCleanup?.();
				rootWatcher.close();
			};
		} catch {
      // Ignore if root watching fails
		}
	}

  /**
   * Stop the server
   */
	public stop(): void {
		if (this.watcherCleanup) {
			this.watcherCleanup();
			this.watcherCleanup = null;
		}

		this.hmrTargetWindow = null;

		super.stop();
	}

  /**
   * Handle file change event
   */
	public notifyChange(path: string): void {
    // Determine update type:
    // - CSS and JS/JSX/TSX files: 'update' (handled by HMR client)
    // - Other files: 'full-reload'
		const isCSS = path.endsWith(".css");
		const isJS = /\.(?:jsx?|tsx?)$/u.test(path);
		const updateType = (isCSS || isJS)
			? "update"
			: "full-reload";

		this.notify({
			"type": updateType,
			"path": path,
			"timestamp": Date.now()
		});
	}

	private resolveExtensionSuffix(filePath: string): string | undefined {
		const extensions = [
			".tsx",
			".ts",
			".jsx",
			".js",
			".mjs",
			".cjs",
			".json"
		];

		return extensions.find((extension) => this.exists(filePath + extension)) ?? extensions.map((extension) => "/index" + extension).find((suffix) => this.exists(filePath + suffix));
	}

	private notify(update: HMRUpdate): void {
    // Emit event for ServerBridge
		this.emitHMRUpdate(update);

    // Send HMR update via postMessage (works with sandboxed iframes)
		if (this.hmrTargetWindow) {
			try {
				this.hmrTargetWindow.postMessage({ ...update, "channel": "vite-hmr" }, "*");
			} catch {
        // Window may be closed or unavailable
			}
		}
	}

  /**
   * Transform and serve a JSX/TS file
   */
	private async transformAndServe(filePath: string, urlPath: string): Promise<ResponseData> {
		try {
			const content = this.vfs.readFileSync(filePath, "utf8");
			const hash = simpleHash(content);

      // Check transform cache
			const cached = this.transformCache.get(filePath);

			if (cached?.hash === hash) {
				const buffer = Buffer.from(cached.code);

				return {
					"statusCode": 200,
					"statusMessage": "OK",
					"headers": {
						"Content-Type": "application/javascript; charset=utf-8",
						"Content-Length": String(buffer.length),
						"Cache-Control": "no-cache",
						"X-Transformed": "true",
						"X-Cache": "hit"
					},
					"body": buffer
				};
			}

			const transformed = this.compile === undefined
				? await transformCode(content, urlPath)
				: await this.compiled(content, filePath, urlPath);

      // Cache the transform result
			this.transformCache.set(filePath, { "code": transformed, "hash": hash });

			const buffer = Buffer.from(transformed);

			return {
				"statusCode": 200,
				"statusMessage": "OK",
				"headers": {
					"Content-Type": "application/javascript; charset=utf-8",
					"Content-Length": String(buffer.length),
					"Cache-Control": "no-cache",
					"X-Transformed": "true"
				},
				"body": buffer
			};
		} catch (error) {
			console.error("[ViteDevServer] Transform error:", error);
			const message = error instanceof Error
				? error.message
				: "Transform failed";
			const body = `// Transform Error: ${message}\nconsole.error(${JSON.stringify(message)});`;

			return {
				"statusCode": 200, // Return 200 with error in code to show in browser console
				"statusMessage": "OK",
				"headers": {
					"Content-Type": "application/javascript; charset=utf-8",
					"X-Transform-Error": "true"
				},
				"body": Buffer.from(body)
			};
		}
	}

	// (the editor's compile, and React Refresh's registration for JSX, as esbuild's transform adds it)
	private async compiled(content: string, filePath: string, urlPath: string): Promise<string> {
		const code = await this.compile(content, filePath);

		return /.(?:jsx|tsx)$/u.test(urlPath)
			? addReactRefresh(code, urlPath)
			: code;
	}

  /**
   * Serve CSS file as a JavaScript module that injects styles
   * This is needed because ES module imports of CSS files need to return JS
   */
	private serveCssAsModule(filePath: string): ResponseData {
		try {
			const css = this.vfs.readFileSync(filePath, "utf8");

      // Create JavaScript that injects the CSS into the document
			const js = `
// CSS Module: ${filePath}
const css = ${JSON.stringify(css)};
const style = document.createElement('style');
style.setAttribute('data-vite-dev-id', ${JSON.stringify(filePath)});
style.textContent = css;
document.head.appendChild(style);
export default css;
`;

			const buffer = Buffer.from(js);

			return {
				"statusCode": 200,
				"statusMessage": "OK",
				"headers": {
					"Content-Type": "application/javascript; charset=utf-8",
					"Content-Length": String(buffer.length),
					"Cache-Control": "no-cache"
				},
				"body": buffer
			};
		} catch (error) {
			return this.serverError(error);
		}
	}

  /**
   * Serve HTML file with HMR client script injected
   *
   * IMPORTANT: React Refresh preamble MUST be injected before any module scripts.
   * The preamble uses top-level await to block until React Refresh is loaded
   * and injectIntoGlobalHook is called. This ensures React Refresh hooks into
   * React BEFORE React is imported by any module.
   */
	/* eslint-disable webawesome/no-html-in-strings -- it edits the HTML served to the preview page, not the editor's UI */
	private serveHtmlWithHMR(filePath: string): ResponseData {
		try {
			let content = this.vfs.readFileSync(filePath, "utf8");

      // Inject a React import map if the HTML doesn't already have one.
      // This lets seed HTML omit the esm.sh boilerplate — the platform provides it.
			if (!content.includes("\"importmap\"")) {
				const imports = {
					"react": `${REACT_CDN}?dev`,
					"react/": `${REACT_CDN}&dev/`,
					"react-dom": `${REACT_DOM_CDN}?dev`,
					"react-dom/": `${REACT_DOM_CDN}&dev/`,
					...this.imports?.()
				};
				const importMap = `<script type="importmap">
${JSON.stringify({ "imports": imports }, null, 2)}
</script>`;

				if (content.includes("</head>")) {
					content = content.replace("</head>", `${importMap}\n</head>`);
				} else if (content.includes("<head>")) {
					content = content.replace("<head>", `<head>\n${importMap}`);
				}
			}

      // Inject React Refresh preamble before any app module scripts.
      // Firefox requires all <script type="importmap"> to appear before any <script type="module">,
      // so if the HTML contains an import map, inject AFTER the last one (not right after <head>).
			const importMapRegex = /<script\b[^>]+\btype\s*=\s*["']importmap["'][^>]*>[\s\S]*?<\/script>/giu;
			let lastImportMapEnd = -1;
			let match = importMapRegex.exec(content);

			while (match !== null) {
				lastImportMapEnd = match.index + match[0].length;
				match = importMapRegex.exec(content);
			}

			if (lastImportMapEnd !== -1) {
        // Insert preamble right after the last import map </script>
				content = content.slice(0, lastImportMapEnd) + REACT_REFRESH_PREAMBLE + content.slice(lastImportMapEnd);
			} else if (content.includes("<head>")) {
				content = content.replace("<head>", `<head>${REACT_REFRESH_PREAMBLE}`);
			} else if (content.includes("<html")) {
        // If no <head>, inject after <html...>
				content = content.replace(/<html[^>]*>/u, `$&${REACT_REFRESH_PREAMBLE}`);
			} else {
        // Prepend if no html tag
				content = REACT_REFRESH_PREAMBLE + content;
			}

      // Inject HMR client script before </head> or </body>
			if (content.includes("</head>")) {
				content = content.replace("</head>", `${HMR_CLIENT_SCRIPT}</head>`);
			} else if (content.includes("</body>")) {
				content = content.replace("</body>", `${HMR_CLIENT_SCRIPT}</body>`);
			} else {
        // Append at the end if no closing tag found
				content += HMR_CLIENT_SCRIPT;
			}

			const buffer = Buffer.from(content);

			return {
				"statusCode": 200,
				"statusMessage": "OK",
				"headers": {
					"Content-Type": "text/html; charset=utf-8",
					"Content-Length": String(buffer.length),
					"Cache-Control": "no-cache"
				},
				"body": buffer
			};
		} catch (error) {
			return this.serverError(error);
		}
	}
	/* eslint-enable webawesome/no-html-in-strings */
}

export default ViteDevServer;
