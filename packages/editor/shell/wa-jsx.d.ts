// JSX typing for the Web Awesome elements the shell and the account page use (as admin's src/wa-jsx.d.ts does for its
// app): preact's own attributes, plus an open index for each component's.
/* eslint-disable ts/naming-convention -- custom-element tag names are hyphenated by spec */
import type { HTMLAttributes } from "preact";

type WaAttributes = HTMLAttributes<HTMLElement> & Record<string, unknown>;
type IconButtonAttributes = HTMLAttributes<HTMLElement> & { "icon": string; "label": string; "pressed"?: boolean; "disabled"?: boolean; "loading"?: boolean; "pill"?: boolean };

declare module "preact" {
	namespace JSX {
		interface IntrinsicElements {
			"wa-badge": WaAttributes;
			"wa-button": WaAttributes;
			"wa-callout": WaAttributes;
			"wa-checkbox": WaAttributes;
			"wa-dialog": WaAttributes;
			"wa-icon": WaAttributes;
			"icon-button": IconButtonAttributes;
			"wa-divider": WaAttributes;
			"wa-dropdown": WaAttributes;
			"wa-dropdown-item": WaAttributes;
			"wa-input": WaAttributes;
			"wa-page": WaAttributes;
			"wa-popover": WaAttributes;
			"wa-relative-time": WaAttributes;
			"wa-spinner": WaAttributes;
			"wa-textarea": WaAttributes;
		}
	}
}
