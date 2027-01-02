/* eslint-disable ts/naming-convention -- custom-element tag names are hyphenated by spec */
import type { HTMLAttributes } from "preact";

type WaAttributes = HTMLAttributes<HTMLElement> & Record<string, unknown>;

declare module "preact" {
	namespace JSX {
		interface IntrinsicElements {
			"async-view": WaAttributes;
			"chat-log": WaAttributes;
			"chat-message": WaAttributes;
			"heading-row": WaAttributes;
			"inline-form": WaAttributes;
			"share-bar": WaAttributes;
			"turn-cost": WaAttributes;
			"wa-badge": WaAttributes;
			"wa-button": WaAttributes;
			"wa-button-group": WaAttributes;
			"wa-callout": WaAttributes;
			"wa-checkbox": WaAttributes;
			"wa-details": WaAttributes;
			"wa-divider": WaAttributes;
			"wa-input": WaAttributes;
			"wa-textarea": WaAttributes;
			"wa-tooltip": WaAttributes;
		}
	}
}
