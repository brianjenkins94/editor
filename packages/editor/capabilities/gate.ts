import type { AskEvent } from "@brianjenkins94/editor-api";
import type { Effect } from "@brianjenkins94/util/silo/evidence";
import type { Policy } from "@brianjenkins94/util/silo/policy";
import { isEntry } from "@brianjenkins94/util/env";
import { effectiveDisposition, isDangerous } from "@brianjenkins94/util/silo/policy";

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
	"mkdtempSync": "write"
};

const FS_ASYNC: Record<string, "read" | "write"> = {
	"readFile": "read",
	"stat": "read",
	"lstat": "read",
	"readdir": "read",
	"realpath": "read",
	"access": "read",
	"readlink": "read",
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
	"symlink": "write"
};

const LANDS = new Set([
	"copyFileSync",
	"cpSync",
	"renameSync",
	"copyFile",
	"cp",
	"rename"
]);

export type Verdict = "allow" | "skip" | "deny";

// What a call the policy asks about is, as the Margin asks it: the answer is how the call goes.
export type Asked = Pick<AskEvent, "capability" | "callee" | "resource" | "resolved" | "dangerous">;

// How a call goes, and what decided it: the policy, or the person's answer at the call, an exception to it.
export interface Answered { "verdict": Verdict; "decided": NonNullable<Effect["decided"]> }

// The run's policy, which an answer can change for the rest of the run, and who's asked; `live` for a run after an edit,
// which nobody's asked about (D-17). What its calls did is counted in `effects`, by capability, what it reached, how it
// went and what decided it, for the run's record (F-64).
export interface Gate { "policy": Policy; "ask": (asked: Asked) => Answered; "live"?: boolean; "effects"?: Map<string, Effect> }

const HOW: Record<Verdict, Effect["how"]> = {
	"allow": "made",
	"skip": "skipped",
	"deny": "denied"
};

// What a run's gated calls did, each kind of call once, with how many times it was made.
export function effectsOf(gate: Gate): Effect[] {
	return [
		...gate.effects?.values() ?? []
	];
}

function counted(gate: Gate, capability: string, resource: string, { verdict, decided }: Answered): Verdict {
	const effects = gate.effects ?? new Map<string, Effect>();
	const key = JSON.stringify([capability, resource, verdict, decided]);
	const known = effects.get(key);

	gate.effects = effects;
	effects.set(key, known === undefined
		? {
				"capability": capability,
				"resource": resource,
				"how": HOW[verdict],
				"calls": 1,
				"decided": decided
			}
		: { ...known, "calls": known.calls + 1 });

	return verdict;
}

// How a call goes: as the policy decides it, or, where it asks, as the person answers (D-16). A live run makes a read the
// policy allows, and skips the rest (D-17).
function answerOf(gate: Gate, capability: string, resource: string, callee: string): Answered {
	const dangerous = isDangerous(capability);
	const disposition = effectiveDisposition(gate.policy, capability, resource, dangerous, {
		"trigger": gate.live === true
			? "edit"
			: "you"
	});

	if (gate.live === true) {
		return {
			"verdict": disposition === "allow" && capability === "fs:read"
				? "allow"
				: "skip",
			"decided": "policy"
		};
	}

	if (disposition !== "review") {
		return { "verdict": disposition, "decided": "policy" };
	}

	return gate.ask({
		"capability": capability,
		"callee": callee,
		"resource": resource,
		"resolved": true,
		"dangerous": dangerous
	});
}

function verdictOf(gate: Gate, capability: string, resource: string, callee: string): Verdict {
	return counted(gate, capability, resource, answerOf(gate, capability, resource, callee));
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

// The fs a program imports, each method that reaches a file decided as it's called: one allowed is made, one skipped
// isn't, as if it did nothing, and one denied fails as a refused call does. `promises` for fs.promises, whose methods
// settle instead; the callback API's call their callback.
export function gatedFs(fs: Record<string, unknown>, cwd: string, gate: Gate, callee = "fs", promises = false): Record<string, unknown> {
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
			const path = resolved(cwd, args[0]);
			const at = verdictOf(gate, "fs:" + op, path, `${callee}.${method}`);
			const lands = LANDS.has(method) && at === "allow"
				? verdictOf(gate, "fs:write", resolved(cwd, args[1]), `${callee}.${method}`)
				: at;

			if (lands === "allow") {
				return real.apply(fs, args);
			}

			const error = lands === "deny"
				? refused(method, path)
				: null;

			if (promises) {
				return error === null
					? Promise.resolve()
					: Promise.reject(error);
			}

			if (method in FS_ASYNC) {
				const callback = args.at(-1);

				if (typeof callback === "function") {
					setTimeout(() => {
						callback(error);
					});
				}

				return undefined;
			}

			if (error !== null) {
				throw error;
			}

			return undefined;
		};
	}

	if (!promises && typeof fs["promises"] === "object") {
		gated["promises"] = gatedFs(fs["promises"] as Record<string, unknown>, cwd, gate, callee + ".promises", true);
	}

	if ("default" in fs) {
		gated["default"] = gated;
	}

	return gated;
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
	const gate: Gate = {
		"policy": EMPTY_POLICY,
		"ask": function(ask) {
			asked.push(ask);

			return {
				"verdict": answer,
				"decided": answer === "allow"
					? "once"
					: "refused"
			};
		}
	};
	const gated = gatedFs(fs, folder, gate) as unknown as typeof import("node:fs");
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
		gate.policy = withRule(EMPTY_POLICY, "fs:write", asked[0]?.resource ?? resolved(folder, "out.txt"), "allow");
		gated.writeFileSync("out.txt", "y");
		assert.equal(asked.length, 0);
		assert.equal(fs.readFileSync(path.join(folder, "out.txt"), "utf8"), "y");

		// The run's record says what its calls did: each kind once, how many times, and what decided it (F-64).
		const out = resolved(folder, "out.txt");
		const said = (how: string, decided: string): number | undefined => effectsOf(gate).find((effect) => effect.capability === "fs:write" && effect.resource === out && effect.how === how && effect.decided === decided)?.calls;

		assert.equal(said("skipped", "refused"), 1);
		assert.equal(said("denied", "refused"), 2);
		assert.equal(said("made", "once"), 1);
		assert.equal(said("made", "policy"), 1);

		// A live run asks nothing: a read is made, and a write is skipped, even one the policy allows.
		gate.live = true;
		gated.writeFileSync("out.txt", "z");
		assert.equal(asked.length, 0);
		assert.equal(gated.readFileSync("out.txt", "utf8"), "y");
	} finally {
		process.chdir(was);
		fs.rmSync(folder, { "recursive": true, "force": true });
	}
}
