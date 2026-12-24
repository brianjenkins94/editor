import type { CommandDefinition } from "../../catalog";

export default {
	"name": "curl",
	"summary": "Fetch a URL, a server's running here too, as a program would.",
	"streaming": true,
	"options": {
		"urls": {
			"format": Array,
			"default": [],
			"positional": "rest",
			"doc": "What to fetch."
		},
		"silent": {
			"format": Boolean,
			"default": false,
			"short": "s",
			"doc": "Say nothing of what fails."
		},
		"showError": {
			"format": Boolean,
			"default": false,
			"short": "S",
			"doc": "With -s, say what fails all the same."
		},
		"fail": {
			"format": Boolean,
			"default": false,
			"short": "f",
			"doc": "Exit with 22 at a status of 400 or more, printing nothing of it."
		},
		"location": {
			"format": Boolean,
			"default": false,
			"short": "L",
			"doc": "Follow redirects."
		},
		"head": {
			"format": Boolean,
			"default": false,
			"short": "I",
			"doc": "Ask for the headers alone, and print them."
		},
		"include": {
			"format": Boolean,
			"default": false,
			"short": "i",
			"doc": "Print the headers before the body."
		},
		"dumpHeader": {
			"format": String,
			"default": "",
			"short": "D",
			"doc": "Write the headers to a file, or - to print them."
		},
		"output": {
			"format": String,
			"default": "",
			"short": "o",
			"doc": "Write the body to a file."
		},
		"remoteName": {
			"format": Boolean,
			"default": false,
			"short": "O",
			"doc": "Write the body to a file with the URL's name."
		},
		"writeOut": {
			"format": String,
			"default": "",
			"short": "w",
			"doc": "Print this after: %{http_code}, %{content_type}, %{size_download}, %{time_total}, %{url_effective}."
		},
		"request": {
			"format": String,
			"default": "",
			"short": "X",
			"doc": "The method."
		},
		"header": {
			"format": Array,
			"default": [],
			"short": "H",
			"doc": "A header, Name: value; again for another."
		},
		"data": {
			"format": Array,
			"default": [],
			"short": "d",
			"doc": "The body, or @ and a file's name (@- for what's piped in), sent with POST."
		},
		"dataRaw": { "format": Array, "default": [], "doc": "The body as it's written." },
		"dataBinary": { "format": Array, "default": [], "doc": "The body, or @ and a file's name, its line breaks kept." },
		"json": { "format": String, "default": "", "doc": "The body, as JSON, or @ and a file's name." },
		"user": {
			"format": String,
			"default": "",
			"short": "u",
			"doc": "name:password."
		},
		"userAgent": {
			"format": String,
			"default": "",
			"short": "A",
			"doc": "The user agent."
		},
		"maxTime": {
			"format": Number,
			"default": 0,
			"short": "m",
			"doc": "Give up after this many seconds."
		},
		"connectTimeout": { "format": Number, "default": 0, "doc": "Accepted: --max-time is the whole of it." },
		"retry": { "format": Number, "default": 0, "doc": "Try again this many times." },
		"retryDelay": { "format": Number, "default": 1, "doc": "Seconds between tries." },
		"retryConnrefused": { "format": Boolean, "default": false, "doc": "Try again where nothing listens, too." },
		"insecure": {
			"format": Boolean,
			"default": false,
			"short": "k",
			"doc": "Accepted: the browser checks certificates."
		},
		"noProgressMeter": { "format": Boolean, "default": false, "doc": "Accepted: there's none." }
	}
} satisfies CommandDefinition;
