import { splitButton } from "./split-button";
import "theme/page";

const ways = [
	{ "label": "This run", "hint": "Every call like it, until the run ends" },
	{ "label": "Always" },
	{ "label": "Everywhere", "disabled": true }
];

export const examples = {
	"Three other ways": () => Object.assign(splitButton({ "label": "Allow", "hint": "Allow this call", "more": "Allow: for how long" }), { "ways": ways }),
	"No other way": () => splitButton({ "label": "Refuse" }),
	"At work": () => Object.assign(splitButton({ "label": "Allow", "loading": true }), { "ways": ways }),
	"Off": () => Object.assign(splitButton({ "label": "Allow", "disabled": true }), { "ways": ways })
};
