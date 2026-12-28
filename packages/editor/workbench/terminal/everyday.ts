import type { Bash, ResolvedCommandContext } from "just-bash/browser";
import type { NodeOutput } from "../programs/node-runner";
import type { CommandResult } from "./catalog";
import { isEntry } from "@brianjenkins94/util/env";
import { ownContext } from "./stopping";

// The options people type at a machine that just-bash's own commands don't take, by what each command is given instead (F-51).

type Execute = (args: string[], ctx: ResolvedCommandContext) => Promise<CommandResult>;

type Rewrite = (args: string[], ctx: ResolvedCommandContext) => string[] | Promise<string[]>;

const UNITS: Record<string, number> = {
	"second": 1,
	"sec": 1,
	"minute": 60,
	"min": 60,
	"hour": 3600,
	"day": 86_400,
	"week": 604_800
};

// A date as GNU's -d takes one said from now, "2 days ago" or "yesterday", in seconds; undefined where it's said otherwise.
function fromNow(said: string): number | undefined {
	const now = Date.now() / 1000;
	const word = {
		"now": 0,
		"today": 0,
		"yesterday": -1,
		"tomorrow": 1
	}[said.trim()];

	if (word !== undefined) {
		return Math.floor(now + word * UNITS["day"]);
	}

	const parts = /^(?:now )?([+-]?) ?(\d+) (second|sec|minute|min|hour|day|week)s?( ago)?$/u.exec(said.trim());

	return parts === null
		? undefined
		: Math.floor(now + (parts[1] === "-" || parts[4] !== undefined
				? -1
				: 1) * Number(parts[2]) * UNITS[parts[3]]);
}

// (-d's argument, beside it or in it)
function dated(args: string[], write: (seconds: number) => string): string[] {
	return args.map(function(arg, index) {
		const [, flag, said] = args[index - 1] === "-d" || args[index - 1] === "--date"
			? ["", "", arg]
			: /^(--date=|-d)(.+)$/u.exec(arg) ?? [];
		const seconds = said === undefined
			? undefined
			: fromNow(said);

		return seconds === undefined
			? arg
			: flag + write(seconds);
	});
}

const SORTS: Record<string, string[]> = {
	"--sort=time": ["-t"],
	"--sort=size": ["-S"]
};

const REWRITES: Record<string, Rewrite> = {
	"ls": (args) => args.flatMap((arg) => SORTS[arg] ?? (/^--(?:color|time-style|block-size|group-directories-first|sort=none)\b/u.test(arg) || arg === "-G"
		? []
		: [arg])),
	"du": (args) => args.flatMap(function(arg, index) {
		if (args[index - 1] === "-d") {
			return ["--max-depth=" + arg];
		}

		if (/^-d\d+$/u.test(arg)) {
			return ["--max-depth=" + arg.slice(2)];
		}

		// (its sizes are in kilobytes as they are)
		const kept = /^-\w+$/u.test(arg)
			? arg.replaceAll(/[dk]/gu, "")
			: arg;

		return kept === "-"
			? []
			: [kept];
	}),
	"cp": (args) => args.map((arg) => (arg === "--archive"
		? "-rp"
		: /^-[\dA-Z_b-z]*a\w*$/u.test(arg)
			? arg.replace("a", "rp")
			: arg)),
	"date": (args) => dated(args, (seconds) => "@" + String(seconds)),
	"touch": (args) => dated(args, (seconds) => new Date(seconds * 1000).toISOString()),
	// (its own options end where the command it runs starts)
	"xargs": function(args) {
		const given: string[] = [];
		let at = 0;

		while (at < args.length && args[at].startsWith("-")) {
			const [, flag, beside] = /^-([ILPdn])(.*)$/u.exec(args[at]) ?? [];

			at += 1;

			if (flag === undefined) {
				given.push(args[at - 1]);
				continue;
			}

			const value = beside === ""
				? args[at]
				: beside;

			at += beside === ""
				? 1
				: 0;
			given.push(...flag === "L"
				? ["-d", "\\n", "-n", value]
				: ["-" + flag, value]);
		}

		// (-I takes a line whole, its spaces too)
		return [
			...given.includes("-I") && !given.includes("-d") && !given.includes("-0")
				? ["-d", "\\n"]
				: [],
			...given,
			...args.slice(at)
		];
	},
	// (a time is a file last written then, which -newer compares with)
	"find": async function(args, ctx) {
		const given: string[] = [];

		for (let at = 0; at < args.length; at += 1) {
			const value = args[at + 1] ?? "";
			const minutes = /^([+-]?)(\d+)$/u.exec(value);
			const seconds = args[at] === "-mmin" && minutes !== null
				? Date.now() / 1000 - Number(minutes[2]) * 60
				: args[at] === "-newermt"
					? fromNow(value) ?? Date.parse(value) / 1000
					: Number.NaN;

			if (Number.isNaN(seconds)) {
				given.push(args[at]);
				continue;
			}

			const then = `/tmp/.since-${crypto.randomUUID().slice(0, 8)}`;

			await ctx.fs.writeFile(then, "");
			await ctx.fs.utimes(then, new Date(seconds * 1000), new Date(seconds * 1000));
			given.push(...minutes?.[1] === "+"
				? ["!"]
				: [], "-newer", then);
			at += 1;
		}

		return given;
	}
};

const done = (stdout: string, stderr: string, exitCode: number): CommandResult => ({ "stdout": stdout, "stderr": stderr, "exitCode": exitCode });

async function compared(args: string[], ctx: ResolvedCommandContext): Promise<CommandResult> {
	const files = args.filter((arg) => !arg.startsWith("-"));
	const silent = args.some((arg) => ["-s", "--silent", "--quiet"].includes(arg));

	if (files.length !== 2) {
		return done("", "cmp: takes two files\n", 2);
	}

	const [one, other] = await Promise.all(files.map(async (file) => (file === "-"
		? Uint8Array.from(String(ctx.stdin), (character) => character.charCodeAt(0))
		: ctx.fs.readFileBuffer(ctx.fs.resolvePath(ctx.cwd, file)).catch(() => undefined))));

	if (one === undefined || other === undefined) {
		return done("", `cmp: ${files[one === undefined
			? 0
			: 1]}: No such file or directory\n`, 2);
	}

	const at = one.findIndex((byte, index) => byte !== other[index]);

	if (at === -1 && one.length === other.length) {
		return done("", "", 0);
	}

	if (at === -1 || at >= other.length) {
		return done("", silent
			? ""
			: `cmp: EOF on ${files[one.length < other.length
				? 0
				: 1]} after byte ${String(Math.min(one.length, other.length))}\n`, 1);
	}

	return done(silent
		? ""
		: `${files.join(" ")} differ: char ${String(at + 1)}, line ${String(one.subarray(0, at).filter((byte) => byte === 10).length + 1)}\n`, "", 1);
}

// Two folders' files, each pair as `diff` has it, and what only one has.
async function foldersDiffer(args: string[], ctx: ResolvedCommandContext, diff: Execute): Promise<CommandResult> {
	const options = args.filter((arg) => arg.startsWith("-") && arg !== "--recursive").map((arg) => (/^-\w+$/u.test(arg)
		? arg.replaceAll("r", "")
		: arg)).filter((arg) => arg !== "-");
	const [one, other] = args.filter((arg) => !arg.startsWith("-"));
	const at = (path: string) => ctx.fs.resolvePath(ctx.cwd, path);
	const isFolder = async (path: string) => (await ctx.fs.stat(at(path))).isDirectory;
	const result = done("", "", 0);

	function also({ stdout, stderr, exitCode }: CommandResult): void {
		result.stdout += stdout;
		result.stderr += stderr;
		result.exitCode = Math.max(result.exitCode, exitCode);
	}

	async function pair(left: string, right: string): Promise<void> {
		if (!await isFolder(left) || !await isFolder(right)) {
			const differ = await diff([...options, left, right], ctx);

			also(differ.stdout === "" || options.includes("-q")
				? differ
				: { ...differ, "stdout": `diff ${["-r", ...options, left, right].join(" ")}\n${differ.stdout}` });

			return;
		}

		const [mine, theirs] = await Promise.all([
			ctx.fs.readdir(at(left)),
			ctx.fs.readdir(at(right))
		]);

		for (const name of [
			...new Set([
				...mine,
				...theirs
			])
		].toSorted()) {
			if (mine.includes(name) && theirs.includes(name)) {
				await pair(`${left}/${name}`, `${right}/${name}`);
			} else {
				also(done(`Only in ${mine.includes(name)
					? left
					: right}: ${name}\n`, "", 1));
			}
		}
	}

	try {
		await pair(one, other);
	} catch {
		return done("", `diff: ${one ?? ""} or ${other ?? ""}: No such file or directory\n`, 2);
	}

	return result;
}

const FOLLOW = /^(?:-[a-z\d]*[fF]|--follow(?:=\w+)?|--retry)$/u;

const FOLLOW_MS = 200;

// tail -f: the end of each file, then what's added to it, until it's stopped.
async function followed(args: string[], ctx: ResolvedCommandContext, tail: Execute, live?: { "writeLive": NodeOutput; "captured": () => boolean }): Promise<CommandResult> {
	const given = args.map((arg) => (FOLLOW.test(arg)
		? arg.startsWith("--")
			? ""
			: arg.replace(/f/iu, "")
		: arg)).filter((arg) => arg !== "" && arg !== "-");
	const files = given.filter((arg, at) => !arg.startsWith("-") && !["-n", "-c"].includes(given[at - 1])).map((file) => ctx.fs.resolvePath(ctx.cwd, file));
	const read = async (file: string) => ctx.fs.readFileBuffer(file).catch(() => new Uint8Array());
	const seen = new Map(await Promise.all(files.map(async (file) => [file, (await read(file)).length] as const)));
	const result = await tail(given, ctx);
	const { signal } = ownContext(ctx);
	const say = (text: string): void => {
		if (live === undefined || live.captured()) {
			result.stdout += text;
		} else {
			live.writeLive("out", text);
		}
	};

	if (files.length === 0) {
		return result;
	}

	const first = result.stdout;

	result.stdout = "";
	say(first);

	while (signal?.aborted !== true) {
		await new Promise(function(resolve) {
			setTimeout(resolve, FOLLOW_MS);
		});

		for (const file of files) {
			const { size } = await ctx.fs.stat(file).catch(() => ({
				"size": seen.get(file)
			}));

			if (size !== seen.get(file)) {
				const bytes = await read(file);

				// (one written anew is read from its start)
				say(new TextDecoder().decode(bytes.subarray(bytes.length < seen.get(file)
					? 0
					: seen.get(file))));
				seen.set(file, bytes.length);
			}
		}
	}

	return { ...result, "exitCode": 130 };
}

// just-bash's commands, taking those options too, put in place of its own in `shell`.
// What tail -f prints goes to `live` as it's written, unless a pipe takes it.
export function takingEverydayOptions<T extends Bash>(shell: T, live?: { "writeLive": NodeOutput; "captured": () => boolean }): T {
	// (each kept as just-bash registered it, but for what it's given: its own reach more of the shell than a command added to it does)
	const { commands } = shell as unknown as { "commands": Map<string, { "name": string; "execute": Execute }> };
	const register = (name: string, execute: Execute): void => {
		commands.set(name, {
			...commands.get(name),
			"name": name,
			"execute": execute
		});
	};

	const own = (name: string): Execute => {
		const command = commands.get(name);

		return async (args, ctx) => command.execute(args, ctx);
	};

	for (const [name, rewrite] of Object.entries(REWRITES)) {
		const execute = own(name);

		register(name, async (args, ctx) => execute(await rewrite(args, ctx), ctx));
	}

	const tail = own("tail");

	register("tail", async (args, ctx) => (args.some((arg) => FOLLOW.test(arg))
		? followed(args, ctx, tail, live)
		: tail(args, ctx)));

	const diff = own("diff");
	const readlink = own("readlink");

	register("diff", async (args, ctx) => (args.some((arg) => arg === "--recursive" || /^-\w*r/u.test(arg))
		? foldersDiffer(args, ctx, diff)
		: diff(args, ctx)));
	shell.registerCommand({
		"name": "realpath",
		"execute": async (args, ctx) => readlink(["-f", ...args], ctx)
	});
	shell.registerCommand({ "name": "cmp", "execute": compared });

	return shell;
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const module = await import("just-bash");
	const shell = takingEverydayOptions(new module.Bash({
		"cwd": "/w",
		"files": {
			"/w/a.txt": "one\ntwo\n",
			"/w/b.txt": "one\nten\n",
			"/w/old/x.ts": "1\n",
			"/w/old/y.ts": "2\n",
			"/w/new/x.ts": "1\n",
			"/w/new/y.ts": "3\n",
			"/w/new/z.ts": "4\n"
		}
	}));
	const line = async (typed: string) => {
		const { stdout, stderr, exitCode } = await shell.exec(typed);

		return [exitCode, stdout + stderr];
	};

	assert.deepEqual(await line("touch -d '2 days ago' b.txt && ls --sort=time --color=never *.txt"), [0, "a.txt\nb.txt\n"]);
	assert.deepEqual(await line("find . -name '*.txt' -mmin -5"), [0, "./a.txt\n"]);
	assert.deepEqual(await line("find . -name '*.txt' -mmin +5"), [0, "./b.txt\n"]);
	assert.deepEqual(await line("find . -name '*.txt' -newermt '1 hour ago'"), [0, "./a.txt\n"]);
	assert.deepEqual(await line("printf 'a b\\nc' | xargs -I{} echo [{}]"), [0, "[a b]\n[c]\n"]);
	assert.deepEqual(await line("printf 'a\\nb\\n' | xargs -P4 -n1 echo -n1"), [0, "-n1 a\n-n1 b\n"]);
	assert.deepEqual(await line("printf 'a b\\nc' | xargs -L1 echo"), [0, "a b\nc\n"]);
	assert.deepEqual(await line("du -sk old | cut -f2; du -d 0 old | cut -f2"), [0, "old\nold\n"]);
	assert.deepEqual(await line("test \"$(date -d yesterday +%F)\" = \"$(date -d '1 day ago' +%F)\" && cp -a old copy && cat copy/x.ts"), [0, "1\n"]);
	assert.deepEqual(await line("diff -rq old new"), [1, "Files old/y.ts and new/y.ts differ\nOnly in new: z.ts\n"]);
	assert.deepEqual(await line("diff -r old copy; realpath old/../a.txt"), [0, "/w/a.txt\n"]);
	// tail -f prints what's added until it's stopped.
	const controller = new AbortController();
	let printed = "";
	const following = takingEverydayOptions(new module.Bash({
		"defenseInDepth": false,
		"cwd": "/w",
		"files": { "/w/log": "one\ntwo\n" }
	}), {
		"writeLive": function(_, data) {
			printed += data;

			if (printed.includes("three")) {
				controller.abort();
			}
		},
		"captured": () => false
	});
	const tailing = following.exec("tail -n1 -f log", { "signal": controller.signal });

	await following.exec("sleep 0.1; echo three >> log");
	await tailing;
	assert.equal(printed, "two\nthree\n");

	assert.deepEqual(await line("cmp a.txt b.txt; cmp -s a.txt a.txt && echo same"), [0, "a.txt b.txt differ: char 6, line 2\nsame\n"]);
}
