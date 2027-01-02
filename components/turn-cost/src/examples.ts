import type { Cost } from "./turn-cost";
import { turnCost } from "./turn-cost";
import "theme/page";

const COST: Cost = {
	"answer": 4800,
	"written": 18_200,
	"added": 96_000,
	"again": 5_310_000,
	"wasted": [
		{ "why": "Failed calls", "tokens": 1240 },
		{ "why": "The same call, answered the same", "tokens": 310 }
	],
	"tools": [
		{ "name": "Shell", "calls": 31, "failed": 2, "trip": 1340, "tokens": 18_100, "carried": 402_000 },
		{ "name": "Read", "calls": 9, "failed": 0, "trip": 50, "tokens": 8700, "carried": 122_000 },
		{ "name": "Edit", "calls": 12, "failed": 1, "trip": 1810, "tokens": 400, "carried": 5200 }
	]
};

export const examples = {
	"A turn": () => Object.assign(turnCost({ "label": "This turn", "note": "12 min" }), { "cost": COST }),
	"Still going": () => Object.assign(turnCost({ "label": "This turn", "busy": true }), {
		"cost": {
			...COST,
			"wasted": [],
			"tools": COST.tools.slice(1, 2)
		}
	}),
	"No tools": () => Object.assign(turnCost({ "label": "This turn", "note": "9 s" }), {
		"cost": {
			...COST,
			"wasted": [],
			"tools": []
		}
	})
};
