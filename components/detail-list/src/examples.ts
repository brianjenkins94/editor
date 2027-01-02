import { detailList } from "./detail-list";
import "theme/components/badge";
import "theme/components/copy-button";
import "theme/page";

function detail(label: string, ...holds: (Node | string)[]) {
	const element = document.createElement("div");

	element.dataset["label"] = label;
	element.append(...holds);

	return element;
}

const code = (text: string) => Object.assign(document.createElement("code"), { "textContent": text });

export const examples = {
	"A parcel": () => detailList({
		"label": "The parcel",
		"children": [
			detail("Sent", "24 December 2026"),
			detail("Carrier", "Northline"),
			detail("Weight", "1.2 kg"),
			detail("Status", Object.assign(document.createElement("wa-badge"), { "variant": "success", "textContent": "Delivered" })),
			detail("Tracking number", code("7F3A 90C2 11BE 4D05"), Object.assign(document.createElement("wa-copy-button"), { "value": "7F3A90C211BE4D05" }))
		]
	}),
	"One not known": () => detailList({
		"label": "The parcel",
		"children": [
			detail("Sent", "24 December 2026"),
			detail("Delivered", "—")
		]
	})
};
