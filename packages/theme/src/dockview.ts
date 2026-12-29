// dockview, the windows and docks a component is made of, with its stylesheet: the one way in to it, so its code and the
// styles for it are one version's. Its colours are theme/tokens', on its theme class.
import styles from "dockview/dist/styles/dockview.css?inline";

export { DockviewComponent, getPanelData, themeDark, themeLight } from "dockview";
export type { DockviewGroupPanel, IDockviewPanel } from "dockview";

const adopted = new WeakSet<Document>();

// Its sheet in `document`, once, under every layer of ours (theme/sheet), so a recipe adjusts it without outranking it.
export function dockviewStyles(document: Document = globalThis.document): void {
	if (!adopted.has(document)) {
		const sheet = new document.defaultView.CSSStyleSheet();

		sheet.replaceSync(`@layer vendor {\n${styles}\n}`);
		document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
		adopted.add(document);
	}
}
