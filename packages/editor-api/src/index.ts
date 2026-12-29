/**
 * What the editor reads from a run: the custom events a debugger sends (Debug Adapter Protocol `event` messages) —
 * tsval's, and any other's. The editor turns each into what it shows and keeps, the same way whichever
 * debugger sent it:
 *
 * - `values`: shown in the margin beside their code, as they come. A debugger that tells many tells them on the Margin's own
 *   channel (./values), as tsval does;
 * - `coverage`: marks the lines that ran, and is kept as the run's evidence (`.silo/evidence/`);
 * - `effects`: what the run did to the world — each gated call, and how it went — kept in its envelope in the run ledger
 *   (`.silo/runs/`);
 * - `ended`: the run's values go from a file's margin, and how it ended short, if it did, is marked on its line. A
 *   debugger that sends none has its values cleared from the program's margin as its session ends;
 * - `ask`: a gated call the policy says to ask about — sent as the debugger stops there (a `stopped` event, reason
 *   `capability`): the question shows on its line, and the answer comes back as a `decide` request;
 * - `recorded`: what an allowed call returned for real, kept so a rule can give it back in its place later;
 * - `tests`: a test file's tests (node:test), each with how it came out and the statements it ran — kept as a trace of
 *   that test on each file it ran, so a file's traces say which tests reach it;
 * - `listening`: a server the program started listens on a port — the run is a service, its preview there;
 * - `raw`, `unread`: its terminal is asked for each key, or a line at a time again; and, as it ends, what was typed that it
 *   never read, which is the next program's;
 * - `message`: what it sent the program that forked it;
 * - `idle`: the run is waiting — on a request, its stdin or a timer — with no stop to step from (until it stops, or ends).
 *
 * What starts a run, Run File, the terminal or a program that runs another, prints its `output` events, and knows how it
 * went by its `exited` (`ExitedEvent`: the protocol's, and what the program threw). What its program is given is its launch
 * configuration's `args`, `cwd` and `env`, and a terminal's run has `__terminal`, a forked one `__channel`.
 *
 * The editor's requests (custom requests, `Requests`):
 *
 * - `decide`, at a capability stop: how the call goes — and, when the answer changed it (a rule saved, a call allowed
 *   for the rest of the run), the policy in effect from now on. Apply it to the call, then continue;
 * - `stdin`: what was typed for the program's standard input — `end` when it's closed (Ctrl-D);
 * - `resize`: its terminal's size, as the program starts and as it changes;
 * - `message`: what the program that forked it sent it.
 *
 * Agents drive a session with DAP's own requests (continue, next, the steps, setVariable) and read it with stackTrace,
 * scopes and variables — a scope named `Event loop` is shown as the run's event loop — so a debugger that answers those
 * is driven like tsval; one with a virtual clock may answer `pace` (`real`, or `fast`: timers don't wait).
 *
 * Gating: a debugger whose runs make gated calls (files written, requests, commands) decides each by the policy the
 * editor gives it — `__policy` in its launch configuration, a silo policy (@brianjenkins94/util/silo/policy, whose
 * `effectiveDisposition` and `givenResult` read it) — and asks about what it says to ask.
 *
 * Every position is in the text that ran: 0-based lines and characters, and `[start, end)` offsets that the editor maps
 * to its BABLR span ids, so a value or a count follows its code through edits and reformats.
 *
 * A live run, the editor running the file again after an edit, has `__live: true` in its launch configuration and what
 * calls returned when they last ran for real as `__recorded` (gate.ts' recordingKey). It must not have effects (writes,
 * requests, commands): give those back as recorded, else skip them. A run the editor records has its id as `__runId`.
 */
import type { Effect, LoadedPackage } from "@brianjenkins94/util/silo/evidence";
import type { Policy } from "@brianjenkins94/util/silo/policy";

export type { Effect, LoadedPackage } from "@brianjenkins94/util/silo/evidence";

/** One value on a line: a name bound (`low`), returned (`return`) or chosen (`if`, 0 its then), in a call, in the turn
 *  of each loop around it there (outermost first). */
export interface LiveValue {
	"line": number;
	"name": string;
	"value": string;
	/** `set`: a value set by hand at a stop, not by the program. `input`: what the program read from outside —
	 *  process.argv, as a command line — on the first line that reads it. `skip`: a call that wasn't made, its capability
	 *  and resource the value. `given`: a call a live run gave what it returned when it last ran for real, instead of
	 *  making it (its capability and resource the value). */
	"kind": "bind" | "return" | "branch" | "set" | "input" | "skip" | "given";
	/** The call it happened in (a `LiveCall.id`); 0 for the top level. */
	"call": number;
	"turns": number[];
	/** The node's offsets: what the margin anchors the value by. */
	"at"?: [number, number];
}

/** A call: its function's name, the line it's declared on and the function's offsets (the top level is call 0, not
 *  listed). */
export interface LiveCall { "id": number; "name": string; "line": number; "at"?: [number, number] }

/** What's new since the last batch, and how many values were dropped so far (a debugger keeps them bounded). `now`:
 *  where the run is, when the last value told was dropped (otherwise it's the last of `values`) — a long run's ball
 *  follows it past the bounds. */
export interface LiveBatch { "values": LiveValue[]; "calls": LiveCall[]; "dropped": number; "now"?: LivePlace }

/** A place a value was told: its line, and its node's offsets. */
export interface LivePlace { "line": number; "at"?: [number, number] }

/** The `values` event: a batch, of `file` — with the text that ran the first time a file's values are told. `replace`:
 *  every value of the file so far, in place of those told before (a preview's recorded stops, each report all its hits). */
export interface ValuesEvent extends LiveBatch { "file": string; "source"?: string; "replace"?: boolean }

/** A `values` event told on the Margin's own channel (./values), not as a custom event (D-14). */
export interface PostedValues { "session": string; "live": boolean; "event": ValuesEvent }

/** On an event that followed values posted apart from it: how many of the session's `values` went before it. */
export interface AfterValues { "after"?: number }

/** One statement's coverage: its range and how often it ran. */
export interface StatementCoverage {
	/** [line, character]. */
	"start": [number, number];
	"end": [number, number];
	"count": number;
	/** Offsets of what anchors it: its head for a statement with a body — an `if`'s condition, a function's name — whose
	 *  span outlives a reformat inside the body; the statement itself otherwise. */
	"anchor"?: [number, number];
}

/** A top-level statement's share of the run: its range and anchor, the statements run in its code, the virtual time
 *  waited before its code ran again, and the statement clock's reading when it first ran. */
export interface StatementProfile { "start": [number, number]; "anchor": [number, number]; "statements": number; "waited": number; "first": number }

/** What went through one observed site over a run: for a value site, how often a value came through, how often it was
 *  nullish, how often each type tag, and a few distinct primitives (kept on the machine, never committed); for a branch,
 *  how often each arm ran. */
export interface SiteObservation {
	"site": "optional" | "nullish" | "branch" | "parameter" | "return";
	"start": [number, number];
	"end": [number, number];
	"seen"?: number;
	"nullish"?: number;
	"tags"?: Record<string, number>;
	"samples"?: (string | number | boolean)[];
	"arms"?: number[];
}

/** The `coverage` event, sent as a run ends: every statement that could run, with how often it did (0 included), and
 *  every observed site that ran — the entry's, and (`files`) each other file of the program's that ran, with its text —
 *  and (`packages`) each package whose code ran, with its version and its folder as the runtime has it. */
export interface CoverageEvent { "file": string; "source"?: string; "statements": StatementCoverage[]; "sites": SiteObservation[]; "profile"?: StatementProfile[]; "files"?: CoverageEvent[]; "packages"?: LoadedPackage[]; "functions"?: FunctionRun[] }

/**
 * A function a run called (tsval's `called` and `escapes`), at the range silo's purity check judges it at: how many
 * calls it got, and how many of them were impure each way — wrote outside it, made an effect, read the clock or random
 * numbers — or called code the run can't see into (`unwatched`: a package's; `unseen`, the first). `first` is the first
 * impurity: what (a name, a key, a mutating method, a capability), its kind and its line. Judged pure and seen impure is
 * a finding (an assumption broke); judged unknown and seen only pure, evidence (silo README, *Purity*).
 */
export interface FunctionRun {
	"start": [number, number];
	"end": [number, number];
	"calls": number;
	"write": number;
	"effect": number;
	"nondeterministic": number;
	"unwatched": number;
	"first"?: { "kind": "write" | "effect" | "nondeterministic"; "what": string; "line": number };
	"unseen"?: string;
}

/** One test a run ran: its suites' and its own titles, how it came out (and, failed, what it threw), the gated calls it
 *  made, and the statements it ran, in each file of the program's — while it ran, its hooks and subtests included. */
export interface TestReport {
	"titles": string[];
	"outcome": "pass" | "fail" | "skip" | "todo";
	"error"?: string;
	/** What a failed assertion compared: each side as its message shows it, and how it compared them. */
	"assertion"?: { "actual": string; "expected": string; "operator"?: string };
	/** How long it took, by the debugger's clock (not the program's, which the deterministic loop keeps). */
	"ms"?: number;
	/** How many statements it ran (the machine's statement clock, as it went on): its work, which what ran beside it
	 *  doesn't change, as it does its time. */
	"statements"?: number;
	/** The gated calls it made while it ran (its hooks' and subtests' too), as the run's `effects` are told. */
	"effects"?: Effect[];
	"files"?: { "file": string; "statements": [[number, number], [number, number]][] }[];
}

/** The `tests` event, sent as a test file's run ends (before `coverage`): its tests in the order they ran — `file` the
 *  test file. */
export interface TestsEvent { "file": string; "tests": TestReport[]; "packages"?: LoadedPackage[]; "loaded"?: string[]; "skipped"?: number }

/** A mutant: the statement starting at a 0-based line and character of a file, skipped wherever it would run, as if
 *  deleted (tsval's VMOptions.skip). A run given one says how many times it skipped it (TestsEvent's `skipped`). */
export interface Skip { "file": string; "line": number; "character": number }

/** The `effects` event: the run's effects so far — all of them, each telling; its last is the run's. */
export interface EffectsEvent { "effects": Effect[] }

/** How a run ended short: it crashed, or was stopped, on `line` (at `at`). */
export interface RunEnd { "kind": "crashed" | "stopped"; "line": number; "at"?: [number, number]; "message"?: string }

/** The `ended` event, once a file the run told values of (or ended short in): its values go, and its end is marked. */
export interface EndedEvent extends AfterValues { "file": string; "source"?: string; "end"?: RunEnd }

/** A variable a rule sets, and to what. */
export interface PlaceSet { "name": string; "value": unknown }

/** The run contract's `__places`: a line (1-based) a rule's placed on, and what it sets once the statement there has run. */
export interface RulePlace { "line": number; "sets": PlaceSet[] }

/** The `ask` event: a gated call stopped at — on `line` (at `at`) of `file`, whose text that ran is `source` — the
 *  capability, the callee as written, and the resource it would reach (`resolved`: known from the run's own values,
 *  not just the argument as written); `dangerous` when the capability is (a write, a command). Answered — by the
 *  editor's `decide`, or the run resumed some other way — once the session tells `values` again, `ended`, or another
 *  `ask`: so a debugger tells a stop's values before its `ask`, not after. */
export interface AskEvent extends AfterValues { "file": string; "source"?: string; "line": number; "at"?: [number, number]; "capability": string; "callee": string; "resource": string; "resolved": boolean; "dangerous": boolean }

/** The `recorded` event: what an allowed call returned, for a rule to give back. */
export interface RecordedEvent { "capability": string; "resource": string; "value": unknown; "request"?: string }

/** The `listening` event: a server the program started listens on `port`. */
export interface ListeningEvent { "port": number }

/** The `raw` event: whether the program's terminal is asked for each key. */
export interface RawEvent { "raw": boolean }

/** The `unread` event: what was typed that the program never read. */
export interface UnreadEvent { "data": string }

/** The `message` event and request: what a forked program and the one that forked it send each other, or that one hung up. */
export type MessageEvent = { "channeled": unknown } | { "unchanneled": true };

/** The protocol's own `exited` event, with whether the run was stopped, and what its program threw, if it did. */
export interface ExitedEvent { "exitCode": number; "stopped"?: true; "error"?: string }

/** The `idle` event. */
export type IdleEvent = Record<string, never>;

/** The `busy` event: the program is computing — told every few seconds while it runs code without stopping or printing,
 *  so what waits on a run (a test run's stall check) can tell a long computation from a run that's stuck. */
export type BusyEvent = Record<string, never>;

/** The `run` event, as the program starts: the id the run is kept under, for what else is kept of it. */
export interface RunEvent { "id": string }

/** Every event, by its name. */
export interface Events {
	"run": RunEvent;
	"values": ValuesEvent;
	"coverage": CoverageEvent;
	"effects": EffectsEvent;
	"ended": EndedEvent;
	"ask": AskEvent;
	"recorded": RecordedEvent;
	"tests": TestsEvent;
	"listening": ListeningEvent;
	"raw": RawEvent;
	"unread": UnreadEvent;
	"message": MessageEvent;
	"idle": IdleEvent;
	"busy": BusyEvent;
}

/** The `decide` request: the call made (`allow`), failed as a refused call does (`deny`), not made — the program going on
 *  as if it had done nothing (`skip`) — or `give`n `value` as its result in its place. `policy`, when the answer changed
 *  it, is the run's from now on: its rules come first (one covering this call decides it — a rule giving its result
 *  gives it), the verdict after. */
export interface DecideRequest {
	"verdict": "allow" | "deny" | "skip" | "give";
	"value"?: unknown;
	"policy"?: Policy;
	/** How it was decided — the person's answer at the stop, an exception to the policy (an Effect's `decided`): allowed
	 *  `once` (or for this run), `always` (a rule in their policy now), or `refused`. */
	"decided"?: "once" | "always" | "refused";
}

/** An answer at a capability stop, as the editor words it (`editor.capability.decide`, the bridge's): allowed, skipped
 *  or denied — this call, for this run, or always (a rule in my policy) — `rule`, a rule made there (in the Rule view)
 *  saved in my policy and deciding the call as it does, or giving its result; `give-once`, a result given the call in
 *  its place, just this once. */
export type CapabilityChoice = "allow-once" | "allow-run" | "allow-always" | "skip" | "skip-run" | "skip-always" | "deny" | "deny-run" | "deny-always" | "rule" | "give-once";

/** The `stdin` request: input for the program's standard input; `end`, it's closed. */
export interface StdinRequest { "data": string; "end"?: boolean }

/** The `resize` request: the terminal's size. */
export interface ResizeRequest { "columns": number; "rows": number }

/** Every request the editor makes of a debugger, by its name. */
export interface Requests {
	"decide": DecideRequest;
	"stdin": StdinRequest;
	"resize": ResizeRequest;
	"message": MessageEvent;
}
