import type { CommandDefinition } from "../../catalog";

const PATHS = {
	"format": Array,
	"default": [],
	"positional": "rest",
	"doc": "Paths (files or folders); none: all."
} as const;

const NOT_HERE = "isn't here: this git has init, clone, config, ls-files, rev-parse, show, status, diff, log, add, restore, commit, branch, switch, fetch, pull, merge --abort and push.";
const NO_HISTORY_EDITS = "isn't here: nothing in this git rewrites history, and git pull is what merges. It has init, clone, config, ls-files, rev-parse, show, status, diff, log, add, restore, commit, branch, switch, fetch, pull, merge --abort and push.";

export default {
	"name": "git",
	"subcommandsNotHere": {
		"rebase": NO_HISTORY_EDITS,
		"cherry-pick": NO_HISTORY_EDITS,
		"revert": NO_HISTORY_EDITS,
		"reset": "isn't here: git restore <path> undoes a file's changes, and git restore --staged <path> unstages it.",
		"stash": "isn't here: to put work aside, commit it on a branch (git switch -c <name>).",
		"rm": "isn't here: delete the file, and it's a change like any other.",
		"mv": "isn't here: rename the file, and it's a change like any other.",
		"blame": "isn't here: git log says what's been committed.",
		"remote": "isn't here: git config remote.origin.url says where origin is, and with a URL after it, changes it.",
		"tag": NOT_HERE
	},
	"leading": {
		"-C": "directory",
		"-c": "config",
		"--git-dir": "gitdir"
	},
	"summary": "git: init, clone, config, ls-files, add, rev-parse, show and http-backend anywhere, and commit, pull --ff-only and push between repositories at a path; status, diff, log, restore, branch, switch, fetch, merge --abort, and pull and push with GitHub, in the workspace's repository.",
	"subcommands": {
		"init": {
			"summary": "Make a repository: an empty one in the folder, or a bare one (--bare) that a clone pushes to.",
			"options": {
				"quiet": {
					"format": Boolean,
					"default": false,
					"short": "q",
					"doc": "Say nothing."
				},
				"bare": { "format": Boolean, "default": false, "doc": "No working tree: the repository is the folder." },
				"initialBranch": {
					"format": String,
					"default": "",
					"short": "b",
					"doc": "The first branch's name."
				},
				"directory": {
					"format": String,
					"default": ".",
					"positional": true,
					"doc": "Where (default: here)."
				}
			}
		},
		"clone": {
			"summary": "Copy a repository at a path into a folder (the repository's name, here), its remote origin.",
			"options": {
				"quiet": {
					"format": Boolean,
					"default": false,
					"short": "q",
					"doc": "Say nothing."
				},
				"repository": {
					"format": String,
					"default": "",
					"positional": true,
					"doc": "Its path."
				},
				"directory": {
					"format": String,
					"default": "",
					"positional": true,
					"doc": "Where."
				}
			}
		},
		"ls-files": {
			"summary": "The files the repository tracks here, by their paths from here."
		},
		"rev-parse": {
			"summary": "The commit a branch or HEAD is at.",
			"options": {
				"rev": {
					"format": String,
					"default": "HEAD",
					"positional": true,
					"doc": "Which."
				},
				"short": { "format": Boolean, "default": false, "doc": "Its first 7 characters, as a build stamps its release." }
			}
		},
		"show": {
			"summary": "A commit and what it changed (the last one), or a file as one has it: <rev>:<path>.",
			"options": {
				"stat": { "format": Boolean, "default": false, "doc": "How many lines of each file changed, not the changes." },
				"nameOnly": { "format": Boolean, "default": false, "doc": "Only which files changed." },
				"object": {
					"format": String,
					"default": "",
					"positional": true,
					"doc": "Which: a branch, a commit or how it begins, HEAD~1; or <rev>:<path>."
				},
				"paths": PATHS
			}
		},
		"http-backend": {
			"summary": "Answer one request for a repository under GIT_PROJECT_ROOT, as a web server's git does: a push, a fetch or a clone."
		},
		"config": {
			"summary": "What the repository's .git/config sets: one setting read by its name, set by its name and a value, or all of them (--list). There's no config here but the repository's.",
			"options": {
				"list": {
					"format": Boolean,
					"default": false,
					"short": "l",
					"doc": "Every setting, as <name>=<value>."
				},
				"get": { "format": Boolean, "default": false, "doc": "Read it, as a name alone does." },
				"unset": { "format": Boolean, "default": false, "doc": "Take it out." },
				"setting": {
					"format": Array,
					"default": [],
					"positional": "rest",
					"doc": "Its name, like remote.origin.url, and the value to set it to."
				}
			}
		},
		"status": {
			"summary": "What's changed: staged, not staged, untracked.",
			"options": {
				"short": {
					"format": Boolean,
					"default": false,
					"short": "s",
					"doc": "Two letters a file."
				}
			}
		},
		"diff": {
			"summary": "The changes against the last commit, as a unified diff.",
			"options": {
				"staged": { "format": Boolean, "default": false, "doc": "The staged changes." },
				"cached": { "format": Boolean, "default": false, "doc": "Same as --staged." },
				"stat": { "format": Boolean, "default": false, "doc": "How many lines of each file changed, not the changes." },
				"nameOnly": { "format": Boolean, "default": false, "doc": "Only which files changed." },
				"paths": PATHS
			}
		},
		"log": {
			"summary": "The commits, newest first.",
			"numberIs": "maxCount",
			"options": {
				"oneline": { "format": Boolean, "default": false, "doc": "One line a commit." },
				"stat": { "format": Boolean, "default": false, "doc": "How many lines of each file changed, not the changes." },
				"nameOnly": { "format": Boolean, "default": false, "doc": "Only which files changed." },
				"maxCount": {
					"format": String,
					"default": "",
					"short": "n",
					"doc": "At most this many."
				},
				"from": {
					"format": Array,
					"default": [],
					"positional": "rest",
					"doc": "A branch or commit to go back from (HEAD), a path to keep to, or both."
				}
			}
		},
		"add": {
			"summary": "Stage changes.",
			"options": {
				"all": {
					"format": Boolean,
					"default": false,
					"short": "A",
					"doc": "Every change."
				},
				"paths": PATHS
			}
		},
		"restore": {
			"summary": "Undo a file's changes, or unstage them (--staged).",
			"options": {
				"staged": {
					"format": Boolean,
					"default": false,
					"short": "S",
					"doc": "Unstage, keeping the changes."
				},
				"paths": PATHS
			}
		},
		"commit": {
			"summary": "Commit what's staged.",
			"options": {
				"message": {
					"format": String,
					"default": "",
					"short": "m",
					"doc": "The message (there's no editor to write one in)."
				},
				"all": {
					"format": Boolean,
					"default": false,
					"short": "a",
					"doc": "Stage what's tracked first."
				},
				"amend": { "format": Boolean, "default": false, "doc": "Not here yet." },
				"quiet": {
					"format": Boolean,
					"default": false,
					"short": "q",
					"doc": "Say nothing."
				}
			}
		},
		"branch": {
			"summary": "List the branches, or make one at HEAD.",
			"options": {
				"all": {
					"format": Boolean,
					"default": false,
					"short": "a",
					"doc": "GitHub's too, as the last fetch saw them."
				},
				"name": {
					"format": String,
					"default": "",
					"positional": true,
					"doc": "A branch to make."
				}
			}
		},
		"version": {
			"summary": "Which git this is.",
			"aliases": ["--version"]
		},
		"switch": {
			"summary": "Onto another branch (one the clone hasn't, fetched from GitHub first); -c makes it at HEAD first, keeping your changes.",
			"options": {
				"create": {
					"format": Boolean,
					"default": false,
					"short": "c",
					"doc": "Make it first."
				},
				"name": {
					"format": String,
					"default": "",
					"positional": true,
					"doc": "The branch."
				}
			}
		},
		"checkout": {
			"summary": "A branch, as switch does; -b makes it first. (A file's changes: git restore.)",
			"options": {
				"create": {
					"format": Boolean,
					"default": false,
					"short": "b",
					"doc": "Make it first."
				},
				"name": {
					"format": String,
					"default": "",
					"positional": true,
					"doc": "The branch."
				}
			}
		},
		"fetch": {
			"summary": "What the GitHub repository has that this hasn't, into origin/<branch> (the branch stays put); --deepen or --unshallow brings the history a clone ends at one commit.",
			"options": {
				"deepen": { "format": String, "default": "", "doc": "That many commits further back than the history ends." },
				"unshallow": { "format": Boolean, "default": false, "doc": "All of it." },
				"remote": {
					"format": String,
					"default": "origin",
					"positional": true,
					"doc": "origin, the only one."
				},
				"branch": {
					"format": String,
					"default": "",
					"positional": true,
					"doc": "The branch; none: the current one."
				}
			}
		},
		"pull": {
			"summary": "Bring a branch (the current one) up to the GitHub repository's: a fast-forward, or a merge when each has moved on (your changes committed first); a conflict's files have both sides marked, and the commit that settles them is the merge. Outside the workspace, from a repository at a path, only a fast-forward (--ff-only).",
			"options": {
				"ffOnly": { "format": Boolean, "default": false, "doc": "Only a fast-forward." },
				"quiet": {
					"format": Boolean,
					"default": false,
					"short": "q",
					"doc": "Say nothing."
				},
				"remote": {
					"format": String,
					"default": "origin",
					"positional": true,
					"doc": "origin, the only one."
				},
				"branch": {
					"format": String,
					"default": "",
					"positional": true,
					"doc": "The branch; none: the current one."
				}
			}
		},
		"merge": {
			"summary": "Only --abort here: a merge waiting on its conflicts, given up (git pull is what merges).",
			"options": {
				"abort": { "format": Boolean, "default": false, "doc": "Every file back as HEAD has it, and the merge forgotten." }
			}
		},
		"push": {
			"summary": "Push a branch (the current one) to the GitHub repository this was loaded from — signed in with GitHub.",
			"options": {
				"force": {
					"format": Boolean,
					"default": false,
					"short": "f",
					"doc": "Even when it isn't a fast-forward."
				},
				"setUpstream": {
					"format": Boolean,
					"default": false,
					"short": "u",
					"doc": "Accepted: the branch is pushed as itself."
				},
				"quiet": {
					"format": Boolean,
					"default": false,
					"short": "q",
					"doc": "Say nothing."
				},
				"remote": {
					"format": String,
					"default": "origin",
					"positional": true,
					"doc": "origin, the only one."
				},
				"branch": {
					"format": String,
					"default": "",
					"positional": true,
					"doc": "The branch; none: the current one."
				}
			}
		}
	}
} satisfies CommandDefinition;
