import type { CommandDefinition } from "../../catalog";

export default {
	"name": "vite",
	"summary": "Serve the project from an in-browser dev server until stopped (Ctrl-C), or do anything else, as build, with the project's own vite.",
	"streaming": true,
	"stopEarly": true,
	"options": {
		"port": { "format": String, "default": "", "doc": "Accepted: each server takes the next free port from 5173." },
		"strictPort": { "format": Boolean, "arg": "strictPort", "default": false, "doc": "Accepted: no other program holds the tab's ports." },
		"host": { "format": Boolean, "default": false, "doc": "Accepted: it's served in this browser." },
		"open": { "format": Boolean, "default": false, "doc": "Accepted: a window opens anyway." },
		"args": { "format": Array, "default": [], "positional": "rest", "doc": "What the project's own vite is given: build, and its options." }
	}
} satisfies CommandDefinition;
