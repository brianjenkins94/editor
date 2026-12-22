import { shareBar } from "./share-bar";
import "theme/page";

export const examples = {
	"Three parts": () => Object.assign(shareBar({ "label": "Words" }), {
		"shares": [
			{ "label": "To read", "amount": 30, "variant": "warning" },
			{ "label": "Plain", "amount": 50, "loud": true },
			{ "label": "Dimmed", "amount": 20 }
		]
	}),
	"Nothing yet": () => shareBar({ "label": "Words, before any" })
};
