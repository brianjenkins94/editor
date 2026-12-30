import type { CommandDefinition } from "../../catalog";

export default {
	"name": "playwright",
	"summary": "Run Playwright's specs in this browser, each test's page in a preview window.",
	"streaming": true,
	"subcommandsNotHere": {
		"install": "has nothing to install: the browser is the one you're in.",
		"codegen": "isn't here: it records in a browser of its own.",
		"show-report": "isn't here: what each test did is in Test Results, and on the lines it ran.",
		"show-trace": "isn't here: what each test did is in Test Results, and on the lines it ran."
	},
	"subcommands": {
		"test": {
			"summary": "Run the specs playwright.config names, or those whose path has one of the words given.",
			"options": {
				"config": { "format": String, "default": "", "short": "c", "doc": "The config file, or the folder it's in." },
				"grep": { "format": String, "default": "", "short": "g", "doc": "Only the tests whose title this expression matches." },
				"list": { "format": Boolean, "default": false, "doc": "Say which spec files would run, and run none." },
				"timeout": { "format": String, "default": "", "doc": "How long a test may take, in ms." },
				"retries": { "format": String, "default": "", "doc": "How many times over a test that fails is run." },
				"headed": { "format": Boolean, "default": false, "doc": "Accepted: a test's page is always in a window here." },
				"reporter": { "format": String, "default": "", "doc": "Accepted: tests are told as node's spec reporter tells them." },
				"workers": { "format": String, "default": "", "short": "j", "doc": "Accepted: tests run one at a time." },
				"project": { "format": String, "default": "", "doc": "Only this one of the config's projects, and those it depends on." },
				"files": { "format": Array, "default": [], "positional": "rest", "doc": "Parts of the paths of the specs to run." }
			}
		}
	}
} satisfies CommandDefinition;
