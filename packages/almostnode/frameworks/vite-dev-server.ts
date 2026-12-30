/**
 * ViteDevServer - Vite-compatible dev server for browser environment
 * Serves files from the disk with JSX/TypeScript transformation
 */

import type { DevServerOptions, HMRUpdate, ResponseData } from "../dev-server";
import { isEntry } from "@brianjenkins94/util/env";
import { REACT_CDN, REACT_DOM_CDN, REACT_REFRESH_CDN } from "../config/cdn";
import { DevServer } from "../dev-server";
import { simpleHash } from "../utils/hash";
import { addReactRefresh } from "./code-transforms";

// Check if we're in a real browser environment (not jsdom or Node.js)
// jsdom has window but doesn't have ServiceWorker or SharedArrayBuffer
const isBrowser = typeof window !== "undefined"
	&& typeof window.navigator !== "undefined"
	&& "serviceWorker" in window.navigator;

/**
 * Check if a file needs transformation
 */
function needsTransform(path: string): boolean {
	return /\.(?:jsx|tsx|ts)$/u.test(path);
}

// The editor's: plain JavaScript loaded as a module, so it's compiled to be counted, as TypeScript is. A classic script
// (asked for without CORS) shares its page's scope with the others, where each one's counter would be declared again, and
// one that's fetched is read as it's written.
function isPlainModule(path: string, headers: Record<string, string>): boolean {
	return /\.m?js$/u.test(path) && !path.includes("/node_modules/") && headers["sec-fetch-dest"] === "script" && headers["sec-fetch-mode"] === "cors";
}

export interface ViteDevServerOptions extends DevServerOptions {
	// The editor's: compiles a module to what the page loads, in place of esbuild, as instrumented to count what it runs.
	"compile": (code: string, filePath: string) => Promise<string>;

	// The editor's: what a page's inline module script imports, where the page finds it, by the page's file.
	"inline"?: (code: string, filePath: string) => Promise<string>;

	// The editor's: whether the page's JSX is React's, whose components React Refresh updates in place. Another's (Preact's)
	// aren't its to update, so a change to one reloads the page.
	"react"?: boolean;

	// The editor's: where a page's bare imports load from, in its import map, past React's defaults.
	"imports"?: () => Record<string, string>;
	// The editor's: the file an address outside the root's folder is, as a package's the page imports.
	"locate"?: (pathname: string) => string | undefined;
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

// An address's path as its file is named, "Plains%20of%20snow.json" for "Plains of snow.json": as it is where it isn't
// encoded ("100%.json"), or where what's encoded would lead out of the folder.
function decoded(pathname: string): string {
	try {
		const name = decodeURIComponent(pathname);

		return name.split("/").includes("..")
			? pathname
			: name;
	} catch {
		return pathname;
	}
}

export class ViteDevServer extends DevServer {
	private hmrTargetWindow: Window | null = null;
	private readonly transformCache = new Map<string, { "code": string; "hash": string }>();
	private readonly compile: ViteDevServerOptions["compile"];
	private readonly inline: ViteDevServerOptions["inline"];
	private readonly react: boolean;
	// (what a page has loaded, or looked for and not found: a change to nothing of it is no news to the page)
	private readonly loaded = new Set<string>();
	private missed = false;
	private readonly imports: ViteDevServerOptions["imports"];
	private readonly locate: ViteDevServerOptions["locate"];

	public constructor(options: ViteDevServerOptions) {
		super(options);
		this.compile = options.compile;
		this.inline = options.inline;
		this.react = options.react ?? true;
		this.imports = options.imports;
		this.locate = options.locate;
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
		body?: Uint8Array
	): Promise<ResponseData> {
    // Parse URL
		const urlObj = new URL(url, "http://localhost");
		let pathname = decoded(urlObj.pathname);

    // Handle root path - serve index.html
		if (pathname === "/") {
			pathname = "/index.html";
		}

    // Resolve the full path
		let filePath = this.locate?.(pathname) ?? this.resolvePath(pathname);

    // Check if file exists
		if (!this.exists(filePath)) {
      // Try with .html extension
			if (this.exists(filePath + ".html")) {
				return this.serveHtml(filePath + ".html");
			}

			// An extensionless import ("./said" for "./said.ts", or a folder for its index): TypeScript's imports leave out
			// the source's extension. What's served is decided by `pathname` below, so it takes the suffix too.
			const suffix = this.resolveExtensionSuffix(filePath);

			if (suffix !== undefined) {
				filePath += suffix;
				pathname += suffix;
			} else if (this.isDirectory(filePath) && this.exists(filePath + "/index.html")) {
				return this.serveHtml(filePath + "/index.html");
			} else {
				this.missed = true;

				return this.notFound(pathname);
			}
		}

    // If it's a directory, redirect to index.html
		if (this.isDirectory(filePath)) {
			if (this.exists(filePath + "/index.html")) {
				return this.serveHtml(filePath + "/index.html");
			}

			return this.notFound(pathname);
		}

		this.loaded.add(filePath);

		// A file asked for as its text, or JSON a module imports: a module of it, as Vite gives it.
		if (urlObj.searchParams.has("raw")) {
			return this.serveValue(this.vfs.readFileSync(filePath, "utf8"));
		}

		if (pathname.endsWith(".json") && headers["sec-fetch-dest"] === "script") {
			return this.serveValue(JSON.parse(this.vfs.readFileSync(filePath, "utf8")));
		}

    // Check if file needs transformation (JSX/TS)
		if (needsTransform(pathname) || isPlainModule(filePath, headers)) {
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
			return this.serveHtml(filePath);
		}

    // Serve static file
		return this.serveFile(filePath);
	}

  /**
   * Stop the server
   */
	public stop(): void {
		this.hmrTargetWindow = null;
	}

  /**
   * Handle file change event
   */
	public notifyChange(path: string, filePath: string): void {
		if (!this.missed && !this.loaded.has(filePath)) {
			return;
		}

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
    // Send HMR update via postMessage (works with sandboxed iframes)
		if (this.hmrTargetWindow) {
			try {
				this.hmrTargetWindow.postMessage({ ...update, "channel": "vite-hmr" }, "*");
			} catch {
        // Window may be closed or unavailable
			}
		}
	}

	private async serveHtml(filePath: string): Promise<ResponseData> {
		this.loaded.add(filePath);

		return this.page(this.vfs.readFileSync(filePath, "utf8"), filePath);
	}

	private serveValue(value: unknown): ResponseData {
		const buffer = Buffer.from(`export default ${JSON.stringify(value)};\n`);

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

			const transformed = await this.compiled(content, filePath, urlPath);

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
			// (said by the server, as Vite does: a module that logged it wouldn't run where another imports a name from it)
			this.notify({
				"type": "error",
				"path": urlPath,
				"message": error instanceof Error
					? error.message
					: String(error),
				"timestamp": Date.now()
			});

			return this.serverError(error);
		}
	}

	// (the editor's compile, and React Refresh's registration for JSX, as esbuild's transform adds it)
	private async compiled(content: string, filePath: string, urlPath: string): Promise<string> {
		const code = await this.compile(content, filePath);

		return this.react && /.(?:jsx|tsx)$/u.test(urlPath)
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
   * A page's HTML with HMR client script injected
   *
   * IMPORTANT: React Refresh preamble MUST be injected before any module scripts.
   * The preamble uses top-level await to block until React Refresh is loaded
   * and injectIntoGlobalHook is called. This ensures React Refresh hooks into
   * React BEFORE React is imported by any module.
   */
	/* eslint-disable webawesome/no-html-in-strings -- it edits the HTML served to the preview page, not the editor's UI */
	public async page(html: string, filePath: string): Promise<ResponseData> {
		try {
			let content = html;

			// (before the page has any of the server's own)
			for (const [whole, start, code] of this.inline === undefined
				? []
				: html.matchAll(/(<script\s(?![^>]*src\s*=)[^>]*type\s*=\s*["']?module\b[^>]*>)([\s\S]*?)<\/script>/giu)) {
				const placed = await this.inline(code, filePath);

				content = content.replace(whole, () => `${start}\n${placed}</script>`);
			}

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

				// (before any script of its own, which could import; a page may leave its head out: the browser starts one for it here)
				content = content.replace(/^(?:\s*<!doctype[^>]*>)?(?:\s*<html[^>]*>)?(?:\s*<head(?:\s[^>]*)?>)?/iu, (start) => start + importMap);
			}

      // Inject React Refresh's preamble and the HMR client, which each module of a React page calls, before any of them.
      // Firefox requires all <script type="importmap"> to appear before any <script type="module">,
      // so if the HTML contains an import map, inject AFTER the last one (not right after <head>).
			const setup = (this.react
				? REACT_REFRESH_PREAMBLE
				: "") + HMR_CLIENT_SCRIPT;
			const importMapRegex = /<script\b[^>]+\btype\s*=\s*["']importmap["'][^>]*>[\s\S]*?<\/script>/giu;
			let lastImportMapEnd = 0;
			let match = importMapRegex.exec(content);

			while (match !== null) {
				lastImportMapEnd = match.index + match[0].length;
				match = importMapRegex.exec(content);
			}

			content = content.slice(0, lastImportMapEnd) + setup + content.slice(lastImportMapEnd);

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

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "vite-"));

	try {
		// What a React page's modules call is set up before any of them runs, whatever tags the page leaves out.
		/* eslint-disable webawesome/no-html-in-strings -- a page to serve, which nothing shows */
		for (const [before, after] of [
			["<!doctype html>", ""],
			["<!doctype html><html><head>", "</head><body></body></html>"],
			["<!doctype html><html><body>", "</body></html>"]
		]) {
			fs.writeFileSync(path.join(root, "index.html"), `${before}<script type=module src=/main.tsx></script>${after}`);
			/* eslint-enable webawesome/no-html-in-strings */

			const server = new ViteDevServer({ "root": root, "compile": async (code) => code });
			const { body } = await server.handleRequest("GET", "/", {});
			const page = body.toString();
			const places = ["\"importmap\"", "$RefreshRuntime$ =", "__vite_hot_context__ =", "src=/main.tsx"].map((each) => page.indexOf(each));

			assert.ok(places[0] > 0);
			assert.deepEqual(places, places.toSorted((one, other) => one - other));
		}

		// A file is found by its name, however the address writes it, and none above the folder is.
		const served = new ViteDevServer({ "root": path.join(root, "maps"), "compile": async (code) => code });

		fs.mkdirSync(path.join(root, "maps"));
		fs.writeFileSync(path.join(root, "above.json"), "{}");

		for (const [name, address] of [
			["Plains of snow.json", "Plains%20of%20snow.json"],
			["C#.json", "C%23.json"],
			["100%.json", "100%.json"]
		]) {
			fs.writeFileSync(path.join(root, "maps", name), JSON.stringify(name));
			assert.equal((await served.handleRequest("GET", "/" + address, {})).body.toString(), JSON.stringify(name));
		}

		assert.equal((await served.handleRequest("GET", "/..%2fabove.json", {})).statusCode, 404);

		// A module that doesn't compile isn't served, and the server says why.
		fs.writeFileSync(path.join(root, "add.ts"), "(");

		const told: { "type": string; "message"?: string }[] = [];
		const refusing = new ViteDevServer({
			"root": root,
			"compile": async function() {
				throw new SyntaxError("add.ts:1:2: Expression expected.");
			}
		});

		refusing.setHMRTarget({ "postMessage": (update: typeof told[number]) => told.push(update) } as unknown as Window);
		assert.equal((await refusing.handleRequest("GET", "/add.ts", {})).statusCode, 500);
		assert.deepEqual(told.map(({ type, message }) => [type, message]), [
			["error", "add.ts:1:2: Expression expected."]
		]);
	} finally {
		fs.rmSync(root, { "recursive": true });
	}
}
