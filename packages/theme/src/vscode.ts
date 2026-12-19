/**
 * theme/vscode — Web Awesome in VS Code's document, or in a webview, following the active VS Code color theme.
 *
 * Neither document has a stylesheet of its own to link (the workbench's build emits JavaScript only, and a webview is
 * given its page as a string), so the styles come in as text and are adopted: Web Awesome's layers, default theme and
 * utility classes; then our brand tokens and the bridge that maps Web Awesome's tokens onto (theme/tokens, Stitches) VS Code's. Not
 * Web Awesome's native styles: VS Code's own native elements, and a webview's default styles, would meet them.
 *
 *     import { followVsCodeTheme } from "theme/vscode";
 *     followVsCodeTheme(workbenchContainer);  // the element VS Code makes `.monaco-workbench`
 *     followVsCodeTheme(document.body);       // in a webview
 */
import layers from "@awesome.me/webawesome/dist/styles/layers.css?inline";
import webAwesomeTheme from "@awesome.me/webawesome/dist/styles/themes/default.css?inline";
import utilities from "@awesome.me/webawesome/dist/styles/utilities.css?inline";
import { brandTokens } from "./tokens";
import { vscodeTheme } from "./vscode-theme";

const adopted = new WeakSet();

/**
 * Adopt the styles into `element`'s document (once per document), and keep `element`'s Web Awesome mode class in step
 * with its VS Code theme type. `element` is `.monaco-workbench`, or a webview's `body`. Returns a function that stops
 * following.
 */
export function followVsCodeTheme(element: HTMLElement): () => void {
	const document = element.ownerDocument;

	if (!adopted.has(document)) {
		adopted.add(document);

		const sheet = new document.defaultView.CSSStyleSheet();

		sheet.replaceSync([layers, webAwesomeTheme, utilities].join("\n"));
		document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
	}

	// (Stitches puts them in its own document's head)
	brandTokens();

	return vscodeTheme(element);
}
