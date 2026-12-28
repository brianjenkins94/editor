import type { AskEvent } from "@brianjenkins94/editor-api";
import type { Effect } from "@brianjenkins94/util/silo/evidence";
import type { Policy, Subject } from "@brianjenkins94/util/silo/policy";
import { isEntry } from "@brianjenkins94/util/env";
import { covers } from "@brianjenkins94/util/silo/evidence";
import { effectiveDisposition, given, givenResult, isDangerous, ruleFor } from "@brianjenkins94/util/silo/policy";

// Which of fs's methods read and which write, by what each does at its first path: its synchronous ones and those that
// make a stream, then the asynchronous ones, fs.promises's (the callback API's share their names). A copy or a rename
// also writes where it lands, its second path.
const FS_SYNC: Record<string, "read" | "write"> = {
	"readFileSync": "read",
	"existsSync": "read",
	"statSync": "read",
	"lstatSync": "read",
	"readdirSync": "read",
	"realpathSync": "read",
	"accessSync": "read",
	"createReadStream": "read",
	"openSync": "read",
	"copyFileSync": "read",
	"cpSync": "read",
	"writeFileSync": "write",
	"appendFileSync": "write",
	"mkdirSync": "write",
	"unlinkSync": "write",
	"rmSync": "write",
	"rmdirSync": "write",
	"renameSync": "write",
	"createWriteStream": "write",
	"truncateSync": "write",
	"mkdtempSync": "write",
	"symlinkSync": "write",
	"linkSync": "write"
};

const FS_ASYNC: Record<string, "read" | "write"> = {
	"readFile": "read",
	"stat": "read",
	"lstat": "read",
	"readdir": "read",
	"realpath": "read",
	"access": "read",
	"readlink": "read",
	"open": "read",
	"copyFile": "read",
	"cp": "read",
	"writeFile": "write",
	"appendFile": "write",
	"mkdir": "write",
	"unlink": "write",
	"rm": "write",
	"rmdir": "write",
	"rename": "write",
	"truncate": "write",
	"mkdtemp": "write",
	"symlink": "write",
	"link": "write"
};

// (a link is made at its second path, to its first)
const LINKS = new Set([
	"symlinkSync",
	"linkSync",
	"symlink",
	"link"
]);

// (a file opened writes as its flags say: a read by default)
const OPENS = new Set([
	"openSync",
	"open"
]);

const LANDS = new Set([
	"copyFileSync",
	"cpSync",
	"renameSync",
	"copyFile",
	"cp",
	"rename"
]);

export type Verdict = "allow" | "skip" | "deny" | "give";

// What a call the policy asks about is, as the Margin asks it: the answer is how the call goes.
export type Asked = Pick<AskEvent, "capability" | "callee" | "resource" | "resolved" | "dangerous">;

// How a call goes, with what it's given in its place if it is, and what decided it: the policy, or the person's answer at
// the call, an exception to it.
export interface Answered { "verdict": Verdict; "value"?: unknown; "decided": NonNullable<Effect["decided"]> }

// The run's policy, which an answer can change for the rest of the run, and who's asked; `live` for a run after an edit,
// which nobody's asked about (D-17). What its calls did is counted in `effects`, by capability, what it reached, how it
// went and what decided it, for the run's record (F-64). `bytes` makes the program's own Buffer of a text given to it. A
// package's gate says which package, by `name@version`, and what its baseline knows it to do (D-36).
// (`tmp`: the run's temporary folder, os.tmpdir(), where a write is made unasked)
// `trial` is a live run whose writes there are made, so a test that writes its own files runs whole, and whose other calls
// are denied, not skipped, so none looks as if it went well (F-125). It has nothing to start a command with (run/worker.ts),
// so one goes on to fail as it does where nothing can be started, unless a rule says otherwise.
export interface Gate { "policy": Policy; "ask": (asked: Asked) => Answered; "live"?: boolean; "trial"?: boolean; "tmp"?: string; "effects"?: Map<string, Effect>; "bytes"?: (text: string) => Uint8Array; "package"?: string; "known"?: readonly string[] }

const HOW: Record<Verdict, Effect["how"]> = {
	"allow": "made",
	"skip": "skipped",
	"deny": "denied",
	"give": "given"
};

// The actions that say how a call goes: the first rule about the call with one of them decides it.
export const DECIDING = [
	"allow",
	"deny",
	"skip",
	"ask",
	"give"
];

// What the policy gives in a call's place, when the rule that decides it is one that gives its result.
export function givenBy(policy: Policy, subject: Subject): { "value": unknown } | undefined {
	const given = givenResult(policy, subject);

	return given !== undefined && given.rule === ruleFor(policy, subject, DECIDING)
		? { "value": given.value }
		: undefined;
}

// (an address as a run's record keeps it, in git: without its query, its fragment and who it signs in as, which can hold a
// secret)
export function keptAs(resource: string): string {
	if (!URL.canParse(resource)) {
		return resource;
	}

	const { protocol, host, pathname } = new URL(resource);

	return `${protocol}//${host}${pathname}`;
}

// The arguments a program runs with: its own, or with none, what a rule gives it (F-63), as the file the workspace runs.
export function argumentsOf(policy: Policy, file: string, args: string[], live = false): string[] {
	if (args.length > 0) {
		return args;
	}

	const rule = given(policy, {
		"program": file.replace(/^\/workspace\//u, ""),
		"trigger": live
			? "edit"
			: "you"
	}, "process.argv");

	return (rule?.values[0] as string[] | undefined)?.map(String) ?? [];
}

// What a run's gated calls did, each kind of call once, with how many times it was made.
export function effectsOf(gate: Pick<Gate, "effects">): Effect[] {
	return [
		...gate.effects?.values() ?? []
	];
}

// (what makes one kind of call: all an effect says but how many times)
export function kindOf({ capability, resource, how, decided, "package": by }: Effect): string {
	return JSON.stringify([
		capability,
		resource,
		how,
		decided,
		by
	]);
}

// The effects of a run and of its threads as one run's: each kind of call once.
export function together(effects: Effect[]): Effect[] {
	const all = new Map<string, Effect>();

	for (const effect of effects) {
		const kind = kindOf(effect);

		all.set(kind, { ...effect, "calls": effect.calls + (all.get(kind)?.calls ?? 0) });
	}

	return [...all.values()];
}

export function counted(gate: Pick<Gate, "effects" | "package">, capability: string, resource: string, { verdict, decided }: Answered): Verdict {
	const effects = gate.effects ?? new Map<string, Effect>();
	const effect: Effect = {
		"capability": capability,
		"resource": resource,
		"how": HOW[verdict],
		"calls": 1,
		"decided": decided,
		...gate.package === undefined
			? {}
			: { "package": gate.package }
	};
	const kind = kindOf(effect);

	gate.effects = effects;
	effects.set(kind, { ...effect, "calls": 1 + (effects.get(kind)?.calls ?? 0) });

	return verdict;
}

// How the policy has a call go that was asked about, if an answer since has decided it: another thread's "always", say.
export function decidedSince(policy: Policy, { capability, resource, dangerous }: Pick<Asked, "capability" | "resource" | "dangerous">): Answered | undefined {
	const subject: Subject = { "trigger": "you", "capability": capability, "resource": resource };
	const given = givenBy(policy, subject);

	if (given !== undefined) {
		return { "verdict": "give", "value": given.value, "decided": "policy" };
	}

	const disposition = effectiveDisposition(policy, capability, resource, dangerous, { "trigger": "you" });

	return disposition === "review"
		? undefined
		: { "verdict": disposition, "decided": "policy" };
}

// How a call goes: as the policy decides it, or, where it asks, as the person answers (D-16). A live run gives what a rule
// gives, makes a read the policy allows, and skips the rest (D-17). A package's call the policy would ask about goes on
// unasked where its baseline knows the package to do it (D-36). A write to the run's temporary folder goes on unasked too,
// as a tool's cache there does, ESLint's jiti's: nothing outside the session's runs sees that folder. Nor does anything
// outside the run see its own node_modules, where Vite puts a config it bundled.
function answerOf(gate: Gate, capability: string, resource: string, callee: string): Answered {
	const dangerous = isDangerous(capability);
	const trigger = gate.live === true
		? "edit"
		: "you";
	const given = givenBy(gate.policy, { "trigger": trigger, "capability": capability, "resource": resource });

	if (given !== undefined) {
		return {
			"verdict": "give",
			"value": given.value,
			"decided": "policy"
		};
	}

	const disposition = effectiveDisposition(gate.policy, capability, resource, dangerous, { "trigger": trigger });
	const undenied = disposition === "allow" || disposition === "review";
	const temporary = capability === "fs:write" && gate.tmp !== undefined && (resource === gate.tmp || resource.startsWith(gate.tmp + "/") || resource.startsWith("/node_modules/"));

	if (gate.live === true) {
		return {
			"verdict": (disposition === "allow" && capability === "fs:read") || (gate.trial === true && undenied && (temporary || capability === "exec"))
				? "allow"
				: gate.trial === true && disposition !== "skip"
					? "deny"
					: "skip",
			"decided": "policy"
		};
	}

	if (disposition !== "review") {
		return { "verdict": disposition, "decided": "policy" };
	}

	if (temporary) {
		return { "verdict": "allow", "decided": "policy" };
	}

	if (gate.known !== undefined && covers(gate.known, capability)) {
		return { "verdict": "allow", "decided": "baseline" };
	}

	return gate.ask({
		"capability": capability,
		"callee": callee,
		"resource": resource,
		"resolved": true,
		"dangerous": dangerous
	});
}

// A package's gate: the run's, with the package (`name@version`) and what its baseline knows it to do, undefined where it
// has none for this version. Its policy, who's asked and what's counted stay the run's, read through to it as they change.
export function packageGate(gate: Gate, pkg: string, known: readonly string[] | undefined): Gate {
	gate.effects ??= new Map();

	return Object.create(gate, {
		"package": { "value": pkg },
		"known": { "value": known }
	}) as Gate;
}

function decidedOf(gate: Gate, capability: string, resource: string, callee: string): Answered {
	const answered = answerOf(gate, capability, resource, callee);

	counted(gate, capability, resource, answered);

	return answered;
}

// A file's contents or a command's output, given as JSON or text: text if the call asked for an encoding, else bytes.
function contentsOf(gate: Gate, value: unknown, options: unknown): string | Uint8Array {
	const text = typeof value === "string"
		? value
		: JSON.stringify(value);
	const encoding = typeof options === "object"
		? (options as { "encoding"?: string } | null)?.encoding
		: options;

	if (typeof encoding === "string" && encoding !== "buffer") {
		return text;
	}

	return gate.bytes?.(text) ?? new TextEncoder().encode(text);
}

// (a path as the program gave it, a string, a URL or bytes)
function named(path: unknown): string {
	if (path instanceof URL) {
		return path.pathname;
	}

	if (path instanceof Uint8Array) {
		return new TextDecoder().decode(path);
	}

	return path as string;
}

// A path as a run reaches it, from the directory the program runs in: what the gate decides, and what a rule made at a
// call in the code is about (F-63).
export function resolved(cwd: string, path: unknown): string {
	return decodeURIComponent(new URL(named(path), "file://" + (cwd.startsWith("/")
		? ""
		: "/") + cwd + "/").pathname);
}

// The error a refused call fails with, as Node's does when it isn't allowed.
function refused(method: string, path: string): Error {
	return Object.assign(new Error(`EACCES: permission denied, ${method} '${path}'`), {
		"code": "EACCES",
		"errno": -13,
		"syscall": method,
		"path": path
	});
}

const READS_CONTENTS = new Set([
	"readFileSync",
	"readFile"
]);

const STREAMS = new Set([
	"createReadStream",
	"createWriteStream"
]);

// The fs a program imports, each method that reaches a file decided as it's called: one allowed is made, one skipped
// isn't, as if it did nothing, one given a value returns it, a read's as the file's contents, and one denied fails as a
// refused call does. `promises` for fs.promises, whose methods
// settle instead; the callback API's call their callback.
// Whether a file opened with these flags is written: named, as "w", "a" or "r+", or numbered, from fs.constants.
function opensToWrite(flags: unknown, constants: Record<string, number> | undefined): boolean {
	if (typeof flags === "number") {
		if (constants === undefined) {
			throw new Error("Not yet implemented.");
		}

		return (flags & (constants["O_WRONLY"] | constants["O_RDWR"] | constants["O_APPEND"] | constants["O_CREAT"] | constants["O_TRUNC"])) !== 0;
	}

	return typeof flags === "string" && /[wa+]/u.test(flags);
}

// Where a write lands: the file a link on its way leads to, so a write through a link is decided as the file it reaches.
// (a file not made yet lands in its folder, wherever that leads)
function landed(realpath: ((path: string) => string) | undefined, path: string): string {
	if (realpath === undefined) {
		return path;
	}

	try {
		return realpath(path);
	} catch {
		const slash = path.lastIndexOf("/");

		return slash <= 0
			? path
			: landed(realpath, path.slice(0, slash)) + path.slice(slash);
	}
}

// (`real`: the fs whose realpathSync finds where a write lands, and whose constants number an open's flags: fs.promises,
// gated as fs's, has neither)
// (`cwd`: where the program is as it calls, since process.chdir moves it)
export function gatedFs(fs: Record<string, unknown>, cwd: () => string, gate: Gate, callee = "fs", promises = false, real = fs): Record<string, unknown> {
	const realpath = typeof real["realpathSync"] === "function"
		? (path: string): string => (real["realpathSync"] as (path: string) => string).call(real, path)
		: undefined;
	const constants = real["constants"] as Record<string, number> | undefined;
	const gated: Record<string, unknown> = { ...fs };
	const table = promises
		? FS_ASYNC
		: {
				...FS_SYNC,
				...FS_ASYNC
			};

	for (const [method, op] of Object.entries(table).filter(([method]) => typeof fs[method] === "function")) {
		const real = fs[method] as (...args: unknown[]) => unknown;

		gated[method] = function(...args: unknown[]) {
			const path = resolved(cwd(), args[LINKS.has(method)
				? 1
				: 0]);
			const how = OPENS.has(method) && opensToWrite(args[1], constants)
				? "write"
				: op;
			const at = decidedOf(gate, "fs:" + how, how === "write"
				? landed(realpath, path)
				: path, `${callee}.${method}`);
			const { verdict, value } = LANDS.has(method) && at.verdict === "allow"
				? decidedOf(gate, "fs:write", landed(realpath, resolved(cwd(), args[1])), `${callee}.${method}`)
				: at;

			if (verdict === "allow") {
				return real.apply(fs, args);
			}

			if (verdict === "give" && STREAMS.has(method)) {
				throw new Error("Not yet implemented.");
			}

			const error = verdict === "deny"
				? refused(method, path)
				: null;
			const result = verdict === "give" && READS_CONTENTS.has(method)
				? contentsOf(gate, value, args[1])
				: value;

			if (promises) {
				return error === null
					? Promise.resolve(result)
					: Promise.reject(error);
			}

			if (method in FS_ASYNC) {
				const callback = args.at(-1);

				if (typeof callback === "function") {
					setTimeout(() => {
						callback(error, result);
					});
				}

				return undefined;
			}

			if (error !== null) {
				throw error;
			}

			return result;
		};

		// (realpath's native one, as Node's has, decided as the other: Vite takes fs.realpathSync.native off Windows)
		if (typeof (real as { "native"?: unknown }).native === "function") {
			Object.assign(gated[method] as object, { "native": gated[method] });
		}
	}

	if (!promises && typeof fs["promises"] === "object") {
		gated["promises"] = gatedFs(fs["promises"] as Record<string, unknown>, cwd, gate, callee + ".promises", true, real);
	}

	if ("default" in fs) {
		gated["default"] = gated;
	}

	return gated;
}

// The files a WebAssembly module opens through WASI, each decided as a package's fs is: what isn't opened, skipped or given
// a value in its place, is refused, as the module takes a descriptor or an error and nothing else.
export function gatedWasiFiles(files: Record<string, unknown>, gate: Gate): Record<string, unknown> {
	const gated = gatedFs(files, () => "/", gate);
	const open = gated["openSync"] as (path: string, ...rest: unknown[]) => unknown;

	return {
		...gated,
		"openSync": function(path: string, ...rest: unknown[]) {
			const fd = open(path, ...rest);

			if (typeof fd !== "number") {
				throw refused("open", path);
			}

			return fd;
		}
	};
}

const SPAWNS = [
	"execFileSync",
	"spawnSync",
	"execSync",
	"execFile",
	"spawn",
	"exec"
];

// (what util.promisify gives in place of one: another way in, decided too)
const PROMISIFIED = Symbol.for("nodejs.util.promisify.custom");

// (a shell's line that runs one command and no more: nothing outside quotes that a shell reads, and nothing in them that it does)
const ONE_COMMAND = /^(?:[^\n$&();<>`|'"\\]|'[^']*'|"(?:[^"$`\\]|\\.)*")*$/u;

// What a decided command comes to without being run, as almostnode's child_process has it.
interface Decided { "status": number | null; "stdout": string; "stderr": string; "error"?: string; "code"?: string }

// What a spawn names: the command line it runs, as the gate decides it, and whether that's node on its own, which isn't
// decided here. execSync's and exec's are a shell's line as it is, and one that runs anything beside node is decided.
function spawnOf(method: string, [command, second, third]: [string, unknown?, unknown?]): { "line": string; "node": boolean } {
	const isNode = (name: string) => name === "node" || name.endsWith("/node");

	if (method === "execSync" || method === "exec") {
		return {
			"line": command,
			"node": isNode(command.trim().split(/\s+/u)[0]) && ONE_COMMAND.test(command.trim())
		};
	}

	const listed = Array.isArray(second)
		? second.map(String)
		: [];

	const line = [command, ...listed].join(" ");
	const { shell } = ((Array.isArray(second)
		? third
		: second) ?? {}) as { "shell"?: unknown };

	return {
		"line": line,
		"node": isNode(command) && (shell === undefined || shell === false || ONE_COMMAND.test(line))
	};
}

// The child_process a program imports, each command it spawns decided as it's called, as the capability exec reaching
// its command line (D-24): one allowed is started, one skipped isn't, as if it did nothing and exited 0, one given a value
// exits 0 having printed it, and one denied fails as a command that can't be started does. node isn't decided here: it's a run of its own, whose calls are.
export function gatedChildProcess(children: Record<string, unknown>, gate: Gate, answering: <T>(decided: Decided, run: () => T) => T): Record<string, unknown> {
	const gated: Record<string, unknown> = { ...children };

	for (const method of SPAWNS.filter((each) => typeof children[each] === "function")) {
		const decided = (real: (...args: unknown[]) => unknown) => function(...args: unknown[]) {
			const { line, node } = spawnOf(method, args as [string, unknown?, unknown?]);

			if (node) {
				return real.apply(children, args);
			}

			const { verdict, value } = decidedOf(gate, "exec", line, `child_process.${method}`);

			if (verdict === "allow") {
				return real.apply(children, args);
			}

			// (answered as the command it isn't, so each way of starting one hears of it as it would)
			return answering({
				"status": verdict === "deny"
					? null
					: 0,
				"stdout": verdict === "give"
					? contentsOf(gate, value, "utf8") as string
					: "",
				"stderr": "",
				...verdict === "deny"
					? { "error": `${method} EACCES`, "code": "EACCES" }
					: {}
			}, () => real.apply(children, args));
		};
		const real = children[method] as (...args: unknown[]) => unknown;
		const promised = Reflect.get(real, PROMISIFIED) as typeof real | undefined;

		gated[method] = decided(real);

		if (promised !== undefined) {
			Reflect.defineProperty(gated[method] as object, PROMISIFIED, { "value": decided(promised) });
		}
	}

	if ("default" in children) {
		gated["default"] = gated;
	}

	return gated;
}

// The fetch a program calls, decided as it's called, as the capability net reaching its address: one allowed is made, one
// skipped isn't, and answers with nothing, one given a value answers with it, text as it is and anything else as JSON,
// and one denied fails as Node's does when it can't connect.
// `gate`, where what the policy leaves to a person is refused, as a machine refuses a port nothing listens at yet: a
// `curl` that waits for a server tries again, rather than stopping to ask.
export function refusing(gate: Gate): Gate {
	return Object.create(gate, {
		"ask": {
			"value": function({ resource }: Asked): never {
				throw new TypeError("fetch failed", {
					"cause": Object.assign(new Error(`connect ECONNREFUSED ${new URL(resource).host}`), {
						"code": "ECONNREFUSED",
						"errno": -111,
						"syscall": "connect"
					})
				});
			}
		}
	}) as Gate;
}

export function gatedFetch(real: typeof fetch, gate: Gate): typeof fetch {
	return async function(input, init) {
		const request = new Request(input, init);
		const { protocol } = new URL(request.url);

		// (what a data: or a blob: URL holds is the program's own)
		if (protocol !== "http:" && protocol !== "https:") {
			return real(request);
		}

		const answered = answerOf(gate, "net", request.url, "fetch");

		switch (counted(gate, "net", keptAs(request.url), answered)) {
			case "allow":
				return real(request);

			case "deny":
				throw new TypeError("fetch failed", {
					"cause": Object.assign(new Error(`connect EACCES ${request.url}`), {
						"code": "EACCES",
						"errno": -13,
						"syscall": "connect"
					})
				});

			case "give":
				return typeof answered.value === "string"
					? new Response(answered.value)
					: Response.json(answered.value);

			default:
				return new Response("");
		}
	};
}

// (a socket the gate didn't connect: denied, it fails as one that can't connect does; given a value, it receives it as
// one message; skipped, it never opens)
class Unconnected extends EventTarget {
	public readonly url: string;
	public readyState: number = WebSocket.CONNECTING;
	public onopen: ((event: Event) => void) | null = null;
	public onmessage: ((event: MessageEvent) => void) | null = null;
	public onerror: ((event: Event) => void) | null = null;
	public onclose: ((event: CloseEvent) => void) | null = null;

	public constructor(url: string, verdict: Verdict, value: unknown) {
		super();
		this.url = url;
		setTimeout(() => {
			if (verdict === "deny") {
				this.readyState = WebSocket.CLOSED;
				this.said(new Event("error"));
				this.said(new CloseEvent("close", { "code": 1006 }));
			} else if (verdict === "give") {
				this.readyState = WebSocket.OPEN;
				this.said(new Event("open"));
				this.said(new MessageEvent("message", {
					"data": typeof value === "string"
						? value
						: JSON.stringify(value)
				}));
			}
		});
	}

	// (as a browser's: refused while it connects, and after, nothing's on the other end)
	public send(): void {
		if (this.readyState === WebSocket.CONNECTING) {
			throw new DOMException("Still in CONNECTING state.", "InvalidStateError");
		}
	}

	public close(): void {
		this.readyState = WebSocket.CLOSED;
	}

	private said(event: Event): void {
		this.dispatchEvent(event);
		(this[`on${event.type}` as "onopen"])?.(event);
	}
}

// A program's or a package's WebSocket, the capability net reaching its address, decided as it's made (D-45).
export function gatedWebSocket(real: typeof WebSocket, gate: Gate): typeof WebSocket {
	return new Proxy(real, {
		"construct": function(target, [url, protocols]: [string | URL, (string | string[])?]) {
			const address = String(url);
			const answered = answerOf(gate, "net", address, "WebSocket");
			const verdict = counted(gate, "net", keptAs(address), answered);

			return verdict === "allow"
				? Reflect.construct(target, [url, protocols])
				: new Unconnected(address, verdict, answered.value);
		}
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const fs = (await import("node:fs")).default as unknown as Record<string, unknown> & typeof import("node:fs");
	const { tmpdir } = await import("node:os");
	const path = await import("node:path");
	const { EMPTY_POLICY, withRule } = await import("@brianjenkins94/util/silo/policy");
	const folder = fs.mkdtempSync(path.join(tmpdir(), "gate-")).replaceAll("\\", "/");
	const asked: Asked[] = [];
	let answer: Verdict = "skip";
	let value: unknown;
	const gate: Gate = {
		"policy": EMPTY_POLICY,
		"ask": function(ask) {
			asked.push(ask);

			return {
				"verdict": answer,
				"value": value,
				"decided": answer === "allow"
					? "once"
					: "refused"
			};
		}
	};
	const gated = gatedFs(fs, () => folder, gate) as unknown as typeof import("node:fs");
	const was = process.cwd();

	// (the program's fs finds a relative path from its directory, as Node's does)
	process.chdir(folder);

	try {
		// A write nothing has decided is asked about, with the file it reaches; skipped, it isn't made.
		gated.writeFileSync("out.txt", "x");
		assert.equal(asked.length, 1);
		assert.equal(asked[0].capability, "fs:write");
		assert.equal(asked[0].callee, "fs.writeFileSync");
		assert.equal(asked[0].resource.endsWith("/out.txt"), true);
		assert.equal(fs.existsSync(path.join(folder, "out.txt")), false);

		// Denied, it fails as a refused call does.
		answer = "deny";
		assert.throws(() => {
			gated.writeFileSync("out.txt", "x");
		}, { "code": "EACCES" });
		await assert.rejects(gated.promises.writeFile("out.txt", "x"), { "code": "EACCES" });

		// Allowed, it's made.
		answer = "allow";
		gated.writeFileSync("out.txt", "x");
		assert.equal(fs.readFileSync(path.join(folder, "out.txt"), "utf8"), "x");

		// A read is made without asking, and a write the policy allows is too.
		asked.length = 0;
		assert.equal(gated.readFileSync("out.txt", "utf8"), "x");
		assert.equal(gated.realpathSync.native("out.txt"), fs.realpathSync.native(path.join(folder, "out.txt")));
		gate.policy = withRule(EMPTY_POLICY, "fs:write", asked[0]?.resource ?? resolved(folder, "out.txt"), "allow");
		gated.writeFileSync("out.txt", "y");
		assert.equal(asked.length, 0);
		assert.equal(fs.readFileSync(path.join(folder, "out.txt"), "utf8"), "y");

		// A package's write its baseline knows it to do is made unasked, counted as the package's and decided by its baseline;
		// a package whose baseline doesn't know it to write is asked about (D-36).
		const writer = gatedFs(fs, () => folder, packageGate(gate, "writer@1.0.0", ["fs:write"])) as unknown as typeof import("node:fs");
		const reader = gatedFs(fs, () => folder, packageGate(gate, "reader@1.0.0", ["fs:read"])) as unknown as typeof import("node:fs");

		asked.length = 0;
		writer.writeFileSync("package.txt", "p");
		assert.equal(asked.length, 0);
		assert.deepEqual(effectsOf(gate).filter((effect) => effect.package !== undefined).map((effect) => [effect.package, effect.capability, effect.decided]), [
			["writer@1.0.0", "fs:write", "baseline"]
		]);
		reader.writeFileSync("package.txt", "q");
		assert.equal(asked.length, 1);
		fs.rmSync(path.join(folder, "package.txt"));

		// A WebSocket is net reaching its address: asked about, and denied, it fails with an error and a close, as one that
		// can't connect does; allowed, it connects (D-45).
		const connected: string[] = [];
		const Sockets = gatedWebSocket(class {
			public constructor(url: string) {
				connected.push(url);
			}
		} as unknown as typeof WebSocket, gate);

		asked.length = 0;
		answer = "deny";

		const refused = new Sockets("wss://asked.example/feed");
		const events = await new Promise<string[]>(function(resolve) {
			const seen: string[] = [];

			refused.onerror = () => seen.push("error");
			refused.onclose = function() {
				seen.push("close");
				resolve(seen);
			};
		});

		assert.deepEqual(events, ["error", "close"]);
		assert.equal(asked[0].capability, "net");
		assert.deepEqual(connected, []);
		answer = "allow";
		assert.ok(new Sockets("wss://asked.example/feed"));
		assert.deepEqual(connected, ["wss://asked.example/feed"]);

		// Given a value, at its stop, it returns that and isn't made.
		answer = "give";
		value = "given-folder";
		assert.equal(gated.mkdtempSync("made-"), "given-folder");
		assert.deepEqual(fs.readdirSync(folder), ["out.txt"]);
		answer = "allow";
		value = undefined;

		// A rule gives it without asking: a read, the contents, as text where it asks for text. The first rule about the call
		// decides it, so a rule before that one wins.
		const rates: Policy = {
			"version": 1,
			"rules": [
				{
					"when": {
						"logicalType_id": "all",
						"predicates": [
							{
								"target_id": "resource",
								"operator_id": "is",
								"argument": resolved(folder, "rates.json")
							}
						]
					},
					"then": [
						{
							"action_id": "give",
							"target_id": "result",
							"argument": { "CA": 0.13 }
						}
					]
				}
			]
		};

		asked.length = 0;
		gate.policy = rates;
		assert.deepEqual(JSON.parse(gated.readFileSync("rates.json", "utf8")), { "CA": 0.13 });
		assert.equal(new TextDecoder().decode(await gated.promises.readFile("rates.json")), JSON.stringify({ "CA": 0.13 }));
		gate.live = true;
		assert.equal(gated.readFileSync("rates.json", "utf8"), JSON.stringify({ "CA": 0.13 }));
		gate.live = false;
		gate.policy = withRule(rates, "fs:read", resolved(folder, "rates.json"), "deny");
		assert.throws(() => gated.readFileSync("rates.json"), { "code": "EACCES" });
		assert.equal(asked.length, 0);
		assert.equal(effectsOf(gate).find((effect) => effect.how === "given" && effect.resource.endsWith("/rates.json"))?.calls, 3);
		gate.policy = withRule(EMPTY_POLICY, "fs:write", resolved(folder, "out.txt"), "allow");

		// A call asked about that an answer has decided since goes as it says, and one it hasn't is still asked about.
		assert.deepEqual(decidedSince(gate.policy, { "capability": "fs:write", "resource": resolved(folder, "out.txt"), "dangerous": true }), { "verdict": "allow", "decided": "policy" });
		assert.equal(decidedSince(gate.policy, { "capability": "fs:write", "resource": resolved(folder, "other.txt"), "dangerous": true }), undefined);

		// What a WebAssembly module opens to write through WASI is asked about; skipped, it's refused, as it takes a
		// descriptor or an error, and nothing's written. What it opens to read isn't asked about.
		const files = gatedWasiFiles(fs, gate) as unknown as typeof import("node:fs");
		const wasm = path.join(folder, "wasm.txt").replaceAll("\\", "/");

		answer = "skip";
		asked.length = 0;
		assert.throws(() => files.openSync(wasm, fs.constants.O_WRONLY | fs.constants.O_CREAT), { "code": "EACCES" });
		assert.equal(asked.length, 1);
		assert.equal(fs.existsSync(wasm), false);
		fs.closeSync(files.openSync(path.join(folder, "out.txt"), fs.constants.O_RDONLY));
		assert.equal(asked.splice(0).length, 1);

		// The run's record says what its calls did: each kind once, how many times, and what decided it (F-64).
		const out = resolved(folder, "out.txt");
		const said = (how: string, decided: string): number | undefined => effectsOf(gate).find((effect) => effect.capability === "fs:write" && effect.resource === out && effect.how === how && effect.decided === decided)?.calls;

		assert.equal(said("skipped", "refused"), 1);
		assert.equal(said("denied", "refused"), 2);
		assert.equal(said("made", "once"), 1);
		assert.equal(said("made", "policy"), 1);

		// (a thread's, added to its run's, are the run's: each kind once)
		assert.equal(together([...effectsOf(gate), ...effectsOf(gate)]).find((effect) => effect.resource === out && effect.how === "denied")?.calls, 4);

		// A live run asks nothing: a read is made, and a write is skipped, even one the policy allows.
		gate.live = true;
		gated.writeFileSync("out.txt", "z");
		assert.equal(asked.length, 0);
		assert.equal(gated.readFileSync("out.txt", "utf8"), "y");
		gate.live = false;

		// A command the program spawns is asked about, as exec reaching its command line, as git-push.ts's test spawns git
		// (D-24): skipped, it isn't started, and does nothing; denied, it can't be; allowed, it is. node is a run of its own,
		// whose calls are decided, so starting it isn't asked about.
		const started: string[] = [];
		let decided: { "stdout": string; "code"?: string } | undefined;
		// (almostnode's, answered in place of what it would run)
		function answering<T>(answer: typeof decided, run: () => T): T {
			decided = answer;

			try {
				return run();
			} finally {
				decided = undefined;
			}
		}
		const children = gatedChildProcess({
			"execFileSync": (file: string, args: string[]) => {
				if (decided?.code !== undefined) {
					throw Object.assign(new Error(decided.code), { "code": decided.code });
				}

				if (decided !== undefined) {
					return decided.stdout;
				}

				started.push([file, ...args].join(" "));

				return "started\n";
			},
			"execSync": (line: string) => {
				started.push(line);
			},
			"spawnSync": (command: string, args: string[]) => {
				if (decided !== undefined) {
					return { "status": decided.code === undefined ? 0 : null, "stdout": decided.stdout, "error": decided.code };
				}

				started.push([command, ...args].join(" "));

				return { "status": 0, "stdout": "started\n" };
			}
		}, gate, answering) as unknown as typeof import("node:child_process");

		asked.length = 0;
		answer = "skip";
		assert.equal(children.execFileSync("git", ["init", "--bare", "repo.git"], { "encoding": "utf8" }), "");
		assert.deepEqual([asked[0].capability, asked[0].callee, asked[0].resource], ["exec", "child_process.execFileSync", "git init --bare repo.git"]);
		assert.equal(children.spawnSync("git", ["status"]).status, 0);
		answer = "give";
		value = "main\n";
		assert.equal(children.execFileSync("git", ["branch"], { "encoding": "utf8" }), "main\n");
		assert.equal(children.spawnSync("git", ["branch"], { "encoding": "utf8" }).stdout, "main\n");
		answer = "deny";
		value = undefined;
		assert.throws(() => children.execFileSync("git", ["push"]), { "code": "EACCES" });
		assert.equal(children.spawnSync("git", ["push"]).error, "EACCES");
		answer = "allow";
		assert.equal(children.execFileSync("git", ["push"], { "encoding": "utf8" }), "started\n");
		asked.length = 0;
		assert.equal(children.execFileSync("node", ["tests.cjs"], { "encoding": "utf8" }), "started\n");
		assert.equal(asked.length, 0);
		assert.deepEqual(started, ["git push", "node tests.cjs"]);

		// (a shell's line is node's alone only if nothing else runs in it, whatever its quotes make it look like)
		for (const line of ["node tests.cjs", "node -e \"console.log('a;b', \\\"c\\\")\"", "node -p '$(1)'"]) {
			children.execSync(line);
		}

		assert.equal(asked.length, 0);

		for (const line of ["node a.js; git push", "node a.js && git push", "node -p \"$(git push)\"", "node a.js > b", "node a.js \\\" ; git push \"b\"", "node a.js\ngit push"]) {
			children.execSync(line);
		}

		assert.equal(asked.length, 6);

		// A fetch is asked about, as net reaching its address, and made only if it's allowed. A run's record keeps the address
		// without its query, which can hold a secret.
		const made: string[] = [];
		const fetches = gatedFetch(function(input) {
			made.push((input as Request).url);

			return Promise.resolve(new Response("from the site"));
		}, gate);
		const site = "https://api.example/users?token=s3cret";

		gate.policy = EMPTY_POLICY;
		gate.effects = undefined;
		asked.length = 0;
		answer = "skip";
		assert.equal(await (await fetches(site)).text(), "");
		answer = "deny";
		await assert.rejects(fetches(new URL(site)), { "name": "TypeError", "message": "fetch failed" });
		answer = "give";
		value = { "name": "given" };
		assert.deepEqual(await (await fetches(new Request(site))).json(), { "name": "given" });
		assert.deepEqual(made, []);
		answer = "allow";
		assert.equal(await (await fetches(site)).text(), "from the site");
		assert.deepEqual(made, [site]);
		assert.deepEqual(asked.map(({ capability, callee, resource }) => [capability, callee, resource]), asked.map(() => ["net", "fetch", site]));
		assert.equal(asked.length, 4);
		assert.deepEqual(effectsOf(gate).map(({ resource, how }) => [resource, how]), ["skipped", "denied", "given", "made"].map((how) => ["https://api.example/users", how]));

		// A program's arguments are its own, or with none, what a rule gives the file.
		const argued: Policy = {
			"version": 1,
			"rules": [
				{
					"when": {
						"logicalType_id": "all",
						"predicates": [
							{ "target_id": "program", "operator_id": "is", "argument": "src/tax.ts" }
						]
					},
					"then": [
						{
							"action_id": "give",
							"target_id": "process.argv",
							"argument": [
								["CA", "two words"]
							]
						}
					]
				}
			]
		};

		assert.deepEqual(argumentsOf(argued, "/workspace/src/tax.ts", []), ["CA", "two words"]);
		assert.deepEqual(argumentsOf(argued, "/workspace/src/tax.ts", ["FR"]), ["FR"]);
		assert.deepEqual(argumentsOf(argued, "/workspace/other.ts", [], true), []);

		// A data: URL is the program's own, and a live run makes none.
		asked.length = 0;
		await fetches("data:text/plain,own");
		gate.live = true;
		assert.equal(await (await fetches(site)).text(), "");
		assert.deepEqual([asked.length, made.length], [0, 2]);
	} finally {
		process.chdir(was);
		fs.rmSync(folder, { "recursive": true, "force": true });
	}

	// On a run's mounts, as the worker has them: the workspace, and the temporary folder beside it.
	const zen = await import("@zenfs/core");

	await zen.configure({
		"mounts": {
			"/workspace": zen.InMemory,
			"/tmp": zen.InMemory
		}
	});

	const mounted = zen.fs as unknown as Record<string, unknown> & typeof import("node:fs");
	const run: Gate = {
		"policy": EMPTY_POLICY,
		"ask": gate.ask,
		"tmp": "/tmp"
	};
	let at = "/workspace";
	const program = gatedFs(mounted, () => at, run) as unknown as typeof import("node:fs");
	const unchanged = (): void => {
		assert.equal(mounted.readFileSync("/workspace/index.ts", "utf8"), "original");
	};

	mounted.writeFileSync("/workspace/index.ts", "original");
	answer = "deny";

	// A write under the temporary folder is made unasked, as a tool's cache is, unless a rule denies it.
	asked.length = 0;
	program.mkdirSync("/tmp/cache", { "recursive": true });
	program.writeFileSync("/tmp/cache/config.mjs", "c");
	// (as is one to the run's own node_modules)
	program.mkdirSync("/node_modules/.vite-temp", { "recursive": true });
	assert.deepEqual(asked, []);
	run.policy = withRule(EMPTY_POLICY, "fs:write", "/tmp/cache/config.mjs", "deny");
	assert.throws(() => {
		program.writeFileSync("/tmp/cache/config.mjs", "d");
	}, { "code": "EACCES" });
	run.policy = EMPTY_POLICY;

	// A relative path is decided from where the program is, not where it began: once it's moved to the workspace, a write
	// it makes there is asked about.
	at = "/tmp/cache";
	program.writeFileSync("config.mjs", "c");
	assert.deepEqual(asked, []);
	at = "/workspace";
	assert.throws(() => {
		program.writeFileSync("index.ts", "moved");
	}, { "code": "EACCES" });
	assert.equal(asked.at(-1)?.resource, "/workspace/index.ts");

	// A trial writes there and nowhere else, even where the policy allows it, and asks nothing.
	asked.length = 0;
	run.live = true;
	program.writeFileSync("/tmp/cache/config.mjs", "live");
	assert.equal(mounted.readFileSync("/tmp/cache/config.mjs", "utf8"), "c");
	run.trial = true;
	run.policy = withRule(EMPTY_POLICY, "fs:write", "/workspace/index.ts", "allow");
	program.writeFileSync("/tmp/cache/config.mjs", "trial");
	assert.throws(() => {
		program.writeFileSync("/workspace/index.ts", "trial");
	}, { "code": "EACCES" });
	assert.equal(mounted.readFileSync("/tmp/cache/config.mjs", "utf8"), "trial");
	unchanged();
	assert.deepEqual(asked, []);
	run.live = false;
	run.trial = false;
	run.policy = EMPTY_POLICY;

	// A write is decided where it lands: through a link there, a workspace file is asked about as itself.
	program.symlinkSync("/workspace/index.ts", "/tmp/link");
	assert.throws(() => {
		program.writeFileSync("/tmp/link", "through the link");
	}, { "code": "EACCES" });
	assert.equal(asked.at(-1)?.resource, "/workspace/index.ts");
	unchanged();

	// A link is a write where it's made.
	asked.length = 0;
	assert.throws(() => {
		program.symlinkSync("/tmp/cache/config.mjs", "/workspace/link.mjs");
	}, { "code": "EACCES" });
	await assert.rejects(program.promises.symlink("/tmp/cache/config.mjs", "/workspace/link.mjs"), { "code": "EACCES" });
	assert.deepEqual(asked.map((each) => each.resource), ["/workspace/link.mjs", "/workspace/link.mjs"]);

	// A file opened to write is a write, by its flags, named or numbered; opened to read, it's a read.
	asked.length = 0;
	assert.throws(() => program.openSync("/workspace/index.ts", "w"), { "code": "EACCES" });
	assert.throws(() => program.openSync("/workspace/index.ts", "r+"), { "code": "EACCES" });
	assert.throws(() => program.openSync("/workspace/index.ts", mounted.constants.O_WRONLY), { "code": "EACCES" });
	await assert.rejects(program.promises.open("/workspace/index.ts", "a"), { "code": "EACCES" });
	assert.equal(asked.length, 4);
	unchanged();
	program.closeSync(program.openSync("/workspace/index.ts", "r"));
	program.closeSync(program.openSync("/workspace/index.ts"));
	assert.equal(asked.length, 4);
}
