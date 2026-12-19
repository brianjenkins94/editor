// What public/ serves that is built, not written there (README.md, "Sign-in methods"): the sign-in pages load nothing but
// this origin's, so their scripts (pages/, from TypeScript) and Web Awesome's components and stylesheet are files of their
// own beside them. wrangler runs this before `dev` and `deploy` (wrangler.jsonc's `build`); what it writes isn't
// committed.
//
//   node scripts/public.ts
import * as path from "node:path";
import { build } from "esbuild";

const root = path.join(import.meta.dirname, "..");

// Each page's script, with what it imports of pages/, but Web Awesome: that's a file of its own, which both load.
await build({
	"entryPoints": [
		path.join(root, "pages", "sign-in.ts"),
		path.join(root, "pages", "passkey.ts")
	],
	"bundle": true,
	"format": "esm",
	"plugins": [
		{
			"name": "webawesome-apart",
			"setup": function(pages) {
				// WORKAROUND: esbuild's filters are Go regular expressions, which take no flags.
				pages.onResolve({ "filter": /^\.\/webawesome$/ }, () => ({ "path": "/webawesome.js", "external": true }));
			}
		}
	],
	"outdir": path.join(root, "public"),
	"logLevel": "warning"
});

await build({
	"entryPoints": [
		path.join(root, "pages", "webawesome.ts")
	],
	"bundle": true,
	"format": "esm",
	"minify": true,
	"legalComments": "none",
	"outfile": path.join(root, "public", "webawesome.js"),
	"logLevel": "warning"
});

// Its layers, native styles, utility classes and default theme.
await build({
	"entryPoints": [
		path.join(root, "node_modules", "@awesome.me", "webawesome", "dist", "styles", "webawesome.css")
	],
	"bundle": true,
	"minify": true,
	"outfile": path.join(root, "public", "webawesome.css"),
	"logLevel": "warning"
});
