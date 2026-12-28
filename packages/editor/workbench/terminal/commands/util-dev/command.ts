import type { CommandDefinition } from "../../catalog";

export default {
	"name": "util-dev",
	"summary": "Serve a folder's page, or a repository's components', from an in-browser dev server, or anything else as the package's own util-dev does.",
	"streaming": true,
	"options": {
		"port": { "format": String, "default": "", "doc": "Accepted: components' pages take the next free port from 5173." }
	}
} satisfies CommandDefinition;
