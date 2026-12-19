/**
 * theme/sheet — the layer order every document of the app shares.
 *
 * Every style is in a layer (theme/stitches puts each in its own): Web Awesome's, then `app`. Where Web Awesome's own
 * sheets are adopted (theme/vscode), they come after every `<style>` in the document, so the order is declared first
 * in the document's head, once (`layerOrder`, which theme/stitches calls as it loads): `vendor` (the DOM we host that
 * isn't ours: dockview's sheet), Web Awesome's own order, then `app`, and in it `app.base`
 * (theme/stitches' globalCss), `app.recipes` (a composed component's), `app.styles` (a surface's styles, theme/styles/*) and
 * `app.overrides` (a use-site `css`).
 */
import { layers } from "./web-awesome";

/** The layers, lowest first: vendors', Web Awesome's in its order (theme/web-awesome's, derived from its layers.css, so
 *  this needn't load Web Awesome), then the app's. */
const ORDER = [
	"@layer vendor;",
	layers,
	"@layer app;",
	"@layer app.base, app.recipes, app.styles, app.overrides;"
].join("\n");

/** The documents whose layer order is in an adopted sheet (where their CSP refuses a `<style>`). */
const adopted = new WeakSet();

/**
 * Put the layer order first in `document`'s head, once; whether the document takes a `<style>`. Where its CSP refuses
 * inline styles (the admin app's `style-src 'self'`), the `<style>` gets no sheet, so the order goes in a constructed
 * sheet adopted ahead of the others instead — the CSSOM, which the CSP allows — and theme/stitches does the same.
 */
export function layerOrder(document: Document = globalThis.document): boolean {
	let order = document.head.querySelector<HTMLStyleElement>("style[data-layer-order]");

	if (order === null) {
		order = document.createElement("style");
		order.dataset["layerOrder"] = "";
		order.textContent = ORDER;
		document.head.prepend(order);
	}

	if (order.sheet !== null) {
		return true;
	}

	if (!adopted.has(document)) {
		const sheet = new document.defaultView.CSSStyleSheet();

		sheet.replaceSync(ORDER);
		document.adoptedStyleSheets = [sheet, ...document.adoptedStyleSheets];
		adopted.add(document);
	}

	return false;
}
