import type { CommandDefinition } from "../../catalog";

const NOT_HERE = "isn't here: this gh has gh run list, view and watch, what the editor's sign-in may read of GitHub Actions.";

export default {
	"name": "gh",
	"summary": "How GitHub's workflows ran: gh run list, gh run view <id> and gh run watch <id>.",
	"streaming": true,
	"subcommandsNotHere": Object.fromEntries([
		"api",
		"auth",
		"browse",
		"cache",
		"issue",
		"pr",
		"release",
		"repo",
		"search",
		"secret",
		"variable",
		"workflow"
	].map((name) => [name, NOT_HERE])),
	"subcommands": {
		"run": {
			"summary": "A repository's workflow runs: list, view <id> or watch <id>.",
			"options": {
				"asked": {
					"format": Array,
					"default": [],
					"positional": "rest",
					"doc": "list, view or watch, and a run's id."
				},
				"repo": {
					"format": String,
					"default": "",
					"short": "R",
					"doc": "Another repository, owner/name."
				},
				"limit": {
					"format": Number,
					"default": 20,
					"short": "L",
					"doc": "list: this many, at most 100."
				},
				"commit": {
					"format": String,
					"default": "",
					"short": "c",
					"doc": "list: a commit's."
				},
				"branch": {
					"format": String,
					"default": "",
					"short": "b",
					"doc": "list: a branch's."
				},
				"workflow": {
					"format": String,
					"default": "",
					"short": "w",
					"doc": "list: a workflow's, by its name or file."
				},
				"status": {
					"format": String,
					"default": "",
					"short": "s",
					"doc": "list: those with this status, or that ended so."
				},
				"event": {
					"format": String,
					"default": "",
					"short": "e",
					"doc": "list: those an event started."
				},
				"job": {
					"format": String,
					"default": "",
					"short": "j",
					"doc": "view: one job's, by its id."
				},
				"log": { "format": Boolean, "default": false, "doc": "view: what its jobs printed." },
				"logFailed": { "format": Boolean, "default": false, "doc": "view: what the steps that failed printed." },
				"verbose": {
					"format": Boolean,
					"default": false,
					"short": "v",
					"doc": "view: every job's steps."
				},
				"exitStatus": { "format": Boolean, "default": false, "doc": "view, watch: exit with 1 if it failed." },
				"interval": {
					"format": Number,
					"default": 10,
					"short": "i",
					"doc": "watch: seconds between looks."
				},
				"compact": { "format": Boolean, "default": false, "doc": "Accepted: watch says each job once, as it ends." },
				"json": { "format": String, "default": "", "doc": "Print these fields as JSON." },
				"jq": {
					"format": String,
					"default": "",
					"short": "q",
					"doc": "What of the JSON to print, as jq has it."
				}
			}
		}
	}
} satisfies CommandDefinition;
