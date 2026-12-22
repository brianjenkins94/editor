import { boxDiagram } from "./box-diagram";
import "theme/page";

const system = {
	"columns": ["Calls in", "Workers", "What they keep"],
	"boxes": [
		{
			"id": "app",
			"column": 0,
			"title": "The editor",
			"kind": "an app, in a browser"
		},
		{
			"id": "anyone",
			"column": 0,
			"title": "Anyone",
			"kind": "visitors and crawlers"
		},
		{
			"id": "api",
			"column": 1,
			"title": "api",
			"kind": "Worker",
			"lines": ["/auth · 6 routes", "/admin · 14 routes, and every one of them audited"],
			"metric": "1.2k requests, 3 errors"
		},
		{
			"id": "site",
			"column": 1,
			"title": "site",
			"kind": "Worker, static assets only"
		},
		{
			"id": "d1",
			"column": 2,
			"title": "accounts",
			"kind": "D1",
			"lines": ["users · 41"]
		}
	],
	"links": [
		{ "from": "app", "to": "api", "label": "DPoP" },
		{ "from": "anyone", "to": "site" },
		{ "from": "api", "to": "d1", "label": "reads" },
		{
			"from": "site",
			"to": "app",
			"label": "redirects",
			"back": true
		}
	]
};

export const examples = {
	"None chosen": () => Object.assign(boxDiagram({ "label": "A small system" }), system),
	"One chosen": () => Object.assign(boxDiagram({ "label": "The same system", "chosen": "site" }), system)
};
