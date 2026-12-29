import type { CoverageEvent, ExitedEvent, RunEnd, StdinRequest, TestsEvent } from "@brianjenkins94/editor-api";
import type { Hub } from "@brianjenkins94/hub";
import type { Logger, Span } from "@brianjenkins94/util/logger";
import type { Policy } from "@brianjenkins94/util/silo/policy";
import type * as vscodeApi from "vscode";
import type { Bablr } from "../bablr";
import type { Answered } from "../run/gate";
import type { Answer, Breakpoint, Breakpoints, Evaluated } from "../run/paused";
import type { Settings } from "../run/session";
import type { Channeled, Ended, Paused, Resized, Typed } from "../run/worker";
import type { OwnExtension } from "../workbench/extensions";
import type { RunRegistry } from "../workbench/programs/running";
import { valuesOf } from "@brianjenkins94/editor-api/values";
import { isEntry } from "@brianjenkins94/util/env";
import { exitOf, runInWorker } from "../run";
import { decidedSince } from "../run/gate";
import { CONTINUE, CONTROL_BYTES, decide, EVALUATE, isHits, PAUSE, putExpression, SCOPES, STEP_BACK, STEP_INTO, STEP_OUT, STEP_OVER, VARIABLES } from "../run/paused";
import { hearStarted, sharedBuffer, withSettings } from "../run/session";
import { waiting } from "../run/waiting";
import { EVAL_DIR } from "../shared/evaluated";
import { installDecide, installPolicy } from "./decide";
import { serveDriven } from "./driven";

// The debug protocol's messages (the Debug Adapter Protocol), as far as this adapter reads them.
interface Request { "seq": number; "type": "request"; "command": string; "arguments"?: Record<string, unknown> }

// One debug session, as its adapter keeps it.
interface Session {
	"vscode": typeof vscodeApi;
	"buffer": SharedArrayBuffer | undefined;
	"hub": Hub;
	"bablr": Bablr;
	"runs": RunRegistry;
	"span": Span;
	"event": (event: string, body?: unknown) => void;
	"print": (category: "stdout" | "stderr", output: string) => void;
	// (what to do once the request being answered has its response: an event that must come after it)
	"then": (next: () => void) => void;
	// (the file launch was given, run once the configuration's done)
	"program"?: string;
	// (what its program is run with: D-15)
	"settings": Settings;
	// (what's typed to its program, sent it on its channel, and its terminal's size as it changes, each once it takes it)
	"typed": ReturnType<typeof waiting<Typed["typed"]>>;
	"sent": ReturnType<typeof waiting<Channeled>>;
	"size"?: Resized["resized"];
	"resize"?: (size: Resized["resized"]) => void;
	// (a live run's, started after a save: F-59)
	"live"?: boolean;
	"stop"?: () => void;
	// (what switches its run's Skip Waits, once it runs)
	"skip"?: (skips: boolean) => void;
	// (each file's breakpoints, by line from 0, as the program's worker reads them, and what sets them again as it runs; the word that continues the program or
	// asks what it sees, with its argument; where it stopped, while it's stopped; and what's waiting on an answer)
	"breakpoints": Breakpoints;
	// (what a session was started to stop at thrown, beside what's ticked in the Breakpoints view: F-185)
	"thrown"?: Breakpoints["thrown"];
	"breaking"?: (breakpoints: Breakpoints) => void;
	"control": Int32Array;
	"tell"?: () => void;
	"paused"?: Paused;
	// (the stops that wait for this one to be gone on from: a thread asks beside the program, and other threads, D-73)
	"stops": Paused[];
	// (the run's from its last answer that changed it: what's asked after goes by it, whichever thread asks)
	"policy"?: Policy;
	"asking": Promise<unknown>;
	"answered"?: (answer: Answer) => void;
	// (the files the run told values of, each with the line of its last, and whether the Margin's been told how it ended)
	"told": Map<string, number>;
	// (tells the Margin its values: D-14)
	"valuesTo": () => ReturnType<typeof valuesOf>;
	"values"?: Awaited<ReturnType<typeof valuesOf>>;
	"ended"?: true;
}

// Where a run ended short, in which file.
type EndIn = RunEnd & { "file": string };

// How the run ended, for the Margin, once (the run contract's `ended`): each file it told values of, and the program, the
// one it ended short in with where. First, what its calls reached (`effects`), which the Margin keeps its trace by, and how
// many times each statement ran (`coverage`), which it draws in the gutter.
function tellEnded(session: Session, result: Ended | undefined): void {
	if (session.ended === true) {
		return;
	}

	session.ended = true;

	if (result !== undefined) {
		const [entry, ...files] = Object.entries(result.covered).toSorted(([one], [other]) => Number(other === session.program) - Number(one === session.program)).map(([file, { source, statements }]): CoverageEvent => ({
			"file": file,
			"source": source,
			"statements": statements,
			"sites": []
		}));

		session.event("effects", { "effects": result.effects });

		if (entry !== undefined) {
			session.event("coverage", { ...entry, "files": files });
		}
	}

	const end = endOf(session, result);

	for (const file of new Set([
		session.program,
		...session.told.keys(),
		end?.file
	].filter((each) => each !== undefined))) {
		const { kind, line, message } = end?.file === file
			? end
			: {};

		session.event("ended", {
			"file": file,
			...session.values.after(),
			...kind === undefined
				? {}
				: {
						"end": { "kind": kind, "line": line, "message": message }
					}
		});
	}
}

// (a run that threw ended on the statement it was running then, and one that's stopped where it was last seen: where it
// stopped, or the last value it told)
function endOf(session: Session, result: Ended | undefined): EndIn | undefined {
	if (result !== undefined) {
		return result.at === undefined
			? undefined
			: {
					"kind": "crashed",
					"file": result.at.file,
					"line": result.at.line,
					"message": result.error
				};
	}

	const [last] = [...session.told].slice(-1);
	const where = session.paused?.calls[0] ?? (last === undefined
		? undefined
		: { "file": last[0], "line": last[1] });

	return { "kind": "stopped", "file": where?.file ?? session.program, "line": where?.line ?? 0 };
}

// (the words are the page's: the run is told them as they change, D-51)
function put(session: Session, word: number): void {
	session.control[0] = word;
	session.tell?.();
}

const WENT_ON = "The program went on before it answered.";

// What the stopped program's worker answers, one question at a time: it reads the word as it wakes. A question asked at
// a stop the program has gone on from, before it was answered, is answered as failed, so the ones after it aren't kept
// waiting.
function ask(session: Session, question: number, argument = 0, expression?: string): Promise<Answer> {
	const at = session.paused;

	if (at === undefined) {
		return Promise.reject(new Error("The program isn't stopped, so there's nothing to show of it."));
	}

	if (at.thread !== undefined) {
		return Promise.reject(new Error("A thread is stopped at its call, not the program, so there's nothing to show of it."));
	}

	const asked = session.asking.then(() => new Promise<Answer>(function(resolve, reject) {
		if (session.paused !== at) {
			resolve({ "failed": WENT_ON });

			return;
		}

		if (expression !== undefined) {
			try {
				putExpression(session.control, expression);
			} catch (error) {
				reject(error as Error);

				return;
			}
		}

		session.answered = resolve;
		session.control[1] = argument;
		put(session, question);
	}));

	session.asking = asked.catch(() => undefined);

	return asked.then(function(answer) {
		if ("failed" in answer) {
			throw new Error(answer.failed);
		}

		return answer;
	});
}

// What an expression is worth in a call of the stopped program's (by its frame's id, from 1): the code runs, so it can
// set what the program sees, and then the views that show that ask again.
async function evaluate(session: Session, expression: string, frame: unknown, sets: boolean): Promise<Evaluated> {
	const evaluated = await ask(session, EVALUATE, typeof frame === "number"
		? frame - 1
		: 0, expression) as Evaluated;

	if (sets) {
		session.then(function() {
			session.event("invalidated", {
				"areas": ["variables"]
			});
		});
	}

	return evaluated;
}

function setBreaking(session: Session, set: Partial<Breakpoints>): void {
	session.breakpoints = {
		...session.breakpoints,
		...set
	};
	session.breaking?.(session.breakpoints);
}

// The stopped program goes on, and what it hadn't answered won't be. (an answer already on its way finds nothing waiting)
function goOn(session: Session): void {
	session.paused = undefined;
	session.answered?.({ "failed": WENT_ON });
	session.answered = undefined;
}

// How a call that's asked about goes, told to what asked: a thread, or the program (D-73).
function answerAsk(session: Session, at: Paused, { verdict, value, policy, decided }: Pick<Answered, "verdict" | "value"> & Partial<Pick<Answered, "decided">> & { "policy"?: Policy }): void {
	if (at.thread !== undefined) {
		at.thread.answers({
			"verdict": verdict,
			"value": value,
			"policy": policy,
			"decided": decided ?? (verdict === "allow"
				? "once"
				: "refused")
		});

		return;
	}

	// (first, so an answer too long to hand the run leaves it stopped, to be answered again)
	decide(session.control, verdict, { "policy": policy, "value": value }, decided);
	session.tell?.();
}

function show(session: Session, at: Paused): void {
	const since = at.ask === undefined || session.policy === undefined
		? undefined
		: decidedSince(session.policy, at.ask);

	if (since !== undefined) {
		answerAsk(session, at, { ...since, "policy": session.policy });
		next(session);

		return;
	}

	session.paused = at;
	session.event("stopped", {
		"reason": at.reason,
		"threadId": 1,
		...at.thrown === undefined
			? {}
			: { "text": `${at.thrown.name}: ${at.thrown.message}` }
	});

	if (at.ask !== undefined) {
		session.event("ask", {
			...at.ask,
			...session.values.after()
		});
	}
}

function next(session: Session): void {
	const at = session.stops.shift();

	if (at !== undefined) {
		show(session, at);
	}
}

// The run stopped, shown once what it's stopped at already is gone on from. One a thread asked goes with the thread.
function stoppedAt(session: Session, at: Paused): void {
	void at.thread?.gone.then(function() {
		session.stops = session.stops.filter((each) => each !== at);

		if (session.paused === at) {
			goOn(session);
			session.event("continued", { "threadId": 1, "allThreadsContinued": true });
			next(session);
		}
	});

	if (session.paused === undefined) {
		show(session, at);
	} else {
		session.stops.push(at);
	}
}

// The stopped program goes on, as Continue or a step says: its worker reads the word as it wakes. A thread's call left
// without an answer is denied, as the program's is.
function resume(session: Session, how: number): void {
	const at = session.paused;

	goOn(session);

	if (at?.thread === undefined) {
		put(session, how);
	} else {
		answerAsk(session, at, { "verdict": "deny" });
	}

	session.then(function() {
		next(session);
	});
}

// The debug protocol counts lines from 1, as the editor shows them; tsval from 0, as TypeScript does.
const FIRST_LINE = 1;

type Handler = (session: Session, args: Record<string, unknown>) => unknown;

// Where each of a file's breakpoints stops, by line from 1 (almostnode's instrument: a page's are the same).
async function stopsOf(vscode: typeof vscodeApi, uri: vscodeApi.Uri, lines: number[]): Promise<(number | undefined)[]> {
	if (lines.length === 0) {
		return [];
	}

	const [{ "default": ts }, { stopLine }, bytes] = await Promise.all([
		import("typescript"),
		import("almostnode/instrument"),
		vscode.workspace.fs.readFile(uri)
	]);
	const file = ts.createSourceFile(uri.path, new TextDecoder().decode(bytes), ts.ScriptTarget.Latest);

	return lines.map((line) => stopLine(file, line));
}

// What the adapter answers of each request: the body of its response, or a throw, which answers it as failed. A request
// it has no handler for is one the debugger doesn't do.
const REQUESTS: Record<string, Handler> = {
	"initialize": async function(session) {
		session.values = await session.valuesTo();
		session.then(function() {
			session.event("initialized");
		});

		return {
			"supportsConfigurationDoneRequest": true,
			"supportsStepBack": true,
			"supportsTerminateRequest": true,
			"supportsEvaluateForHovers": true,
			"supportsSetExpression": true,
			"supportsConditionalBreakpoints": true,
			"supportsHitConditionalBreakpoints": true,
			"supportsLogPoints": true,
			"supportsExceptionInfoRequest": true,
			"exceptionBreakpointFilters": [
				{ "filter": "all", "label": "All Exceptions", "description": "Stops where the program throws, whether or not it catches it." },
				{ "filter": "uncaught", "label": "Uncaught Exceptions", "description": "Stops where the program throws what no catch it's in takes." }
			]
		};
	},
	"launch": function(session, args) {
		sharedBuffer(session.buffer);
		session.program = args["program"] as string;
		session.settings = args as Settings;
		session.size = session.settings.__terminal;
		session.live = args["__live"] === true || session.settings.__unasked === true;
		session.thrown = args["exceptions"] as Breakpoints["thrown"];

		return undefined;
	},
	// (a file's breakpoints, all of them each time, and as the program runs too. One where no statement starts is moved to the
	// next in its function, and one with none to move to says so)
	"setBreakpoints": async function(session, args) {
		const { source, breakpoints = [] } = args as { "source": { "path": string }; "breakpoints"?: { "line": number; "condition"?: string; "hitCondition"?: string; "logMessage"?: string }[] };

		// (by its URI's path, as tsval names the file: VS Code gives a path as the platform writes one, backslashes on Windows)
		const uri = session.vscode.Uri.file(source.path);
		const stops = await stopsOf(session.vscode, uri, breakpoints.map((breakpoint) => breakpoint.line));

		const wrong = stops.map(function(line, index) {
			const { hitCondition } = breakpoints[index];

			if (line === undefined) {
				return "Nothing starts here, or after it in its function, for the program to stop at.";
			}

			return hitCondition === undefined || isHits(hitCondition)
				? undefined
				: `A hit count is a number, or one after >, >=, <, <=, == or %: ${hitCondition} isn't.`;
		});

		setBreaking(session, {
			"files": {
				...session.breakpoints.files,
				[uri.path]: stops.flatMap(function(line, index): Breakpoint[] {
					const { condition, hitCondition, logMessage } = breakpoints[index];

					return wrong[index] === undefined
						? [
								{
									"line": line - FIRST_LINE,
									"condition": condition,
									"hits": hitCondition,
									"log": logMessage
								}
							]
						: [];
				})
			}
		});

		return {
			"breakpoints": stops.map((line, index) => (wrong[index] === undefined
				? { "verified": true, "line": line }
				: { "verified": false, "line": line ?? breakpoints[index].line, "message": wrong[index] }))
		};
	},
	"setExceptionBreakpoints": function(session, args) {
		const filters = args["filters"] as string[];

		setBreaking(session, {
			"thrown": (["all", "uncaught"] as const).find((filter) => filters.includes(filter))
		});

		return undefined;
	},
	"exceptionInfo": function(session) {
		const { thrown } = session.paused;

		return {
			"exceptionId": thrown.name,
			"description": thrown.message,
			"breakMode": thrown.caught
				? "always"
				: "unhandled",
			"details": { "message": thrown.message, "typeName": thrown.name, "stackTrace": thrown.stack }
		};
	},
	// The program runs once the breakpoints are set, and what it logs is the Debug Console's, and what started the session's
	// (D-15).
	"configurationDone": function(session) {
		const { vscode, buffer, hub, bablr, runs, program, span, live } = session;
		const { args, cwd, env, imports, execArgv, __title, "__run": run, "__agent": agent, "__enter": enter, "__terminal": terminal, "__channel": channel } = session.settings;
		const { "promise": stopped, resolve } = Promise.withResolvers<void>();
		const title = __title ?? (live === true
			? "Live"
			: "Run");
		// (a run nobody listed, F5's or a live one, is listed here, under the id it's kept under)
		const listed = run === undefined
			? runs.start({
					// (code it was given has no file worth naming)
					"title": program.startsWith(EVAL_DIR)
						? title
						: `${title} ${vscode.workspace.asRelativePath(program)}`,
					"kind": "task",
					"cwd": vscode.workspace.getWorkspaceFolder(vscode.Uri.file(program))?.uri.path ?? "/",
					"origin": { "other": title },
					"entry": program,
					"runtime": "tsval"
				}, resolve)
			: undefined;
		// (an agent's run stops at none of the person's, and one that's entered stops at its call too)
		const breakpointsOf = (breakpoints: Breakpoints): Breakpoints => (enter === undefined
			? breakpoints
			: {
					...breakpoints,
					"files": {
						...breakpoints.files,
						[program]: [
							{ "line": enter }
						]
					}
				});
		// (a live run starts as a file's saved, so only a breakpoint stops it)
		const thrownOf = ({ thrown, ...breakpoints }: Breakpoints): Breakpoints => (live === true
			? breakpoints
			: {
					...breakpoints,
					"thrown": [thrown, session.thrown].includes("all")
						? "all"
						: thrown ?? session.thrown
				});

		session.stop = resolve;
		session.event("run", { "id": run ?? listed.id });
		session.then(function() {
			void runInWorker(vscode, vscode.Uri.file(program), buffer, title, {
				"args": args,
				"cwd": cwd,
				"env": env,
				"imports": imports,
				"execArgv": execArgv,
				"id": run ?? listed?.id,
				"hub": hub,
				"live": live,
				// (each value as it's made, for the Margin: D-14)
				"values": function(event) {
					const line = (event.now ?? event.values.at(-1))?.line;

					session.told.delete(event.file);
					session.told.set(event.file, line ?? session.told.get(event.file) ?? 0);
					session.values.tell(event);
				},
				"log": function(line) {
					session.print("stdout", line + "\n");
				},
				"write": function(stream, data) {
					session.print(stream === "out"
						? "stdout"
						: "stderr", data);
				},
				"listening": function(port) {
					session.event("listening", { "port": port });
				},
				"typing": session.typed.hearing,
				"terminal": terminal && {
					"reads": terminal.reads,
					"writes": terminal.writes,
					"size": () => session.size,
					"resizing": function(resize) {
						session.resize = resize;
					},
					"raw": function(raw) {
						session.event("raw", { "raw": raw });
					},
					"unread": function(data) {
						session.event("unread", { "data": data });
					}
				},
				"channel": channel && {
					"sending": session.sent.hearing,
					"heard": function(message) {
						session.event("message", message);
					}
				},
				"stopped": stopped,
				"skipping": function(skip) {
					session.skip = skip;
				},
				"breakpoints": agent === true
					? { "files": {} }
					: breakpointsOf(thrownOf(session.breakpoints)),
				"breaking": function(set) {
					session.breaking = agent === true
						? undefined
						: (breakpoints) => { set(breakpointsOf(thrownOf(breakpoints))); };
				},
				"control": session.control,
				"controlling": function(tell) {
					session.tell = tell;
				},
				// (a call's stop asks too, after the values made before it: D-16)
				"paused": function(at) {
					// (in the editor's own program, not the code it entered: on into that, or past it to the end)
					if (enter !== undefined && at.reason !== "capability" && at.calls[0].file === program) {
						put(session, at.calls[0].line === enter
							? STEP_INTO
							: CONTINUE);

						return;
					}

					stoppedAt(session, at);
				},
				"answered": function(answer) {
					const { answered } = session;

					session.answered = undefined;
					answered?.(answer);
				}
			}, bablr, span).then(function(result) {
				listed?.end(exitOf(result), result === undefined);
				tellEnded(session, result);

				if (result?.error !== undefined) {
					session.print("stderr", result.error + "\n");
				}

				if (result?.tests !== undefined) {
					session.event("tests", {
						"file": program,
						"tests": result.tests.map(({ titles, outcome, ms }) => ({ "titles": titles, "outcome": outcome, "ms": ms }))
					} satisfies TestsEvent);
				}

				session.event("exited", {
					"exitCode": exitOf(result),
					"stopped": result === undefined || undefined,
					"error": result?.error
				} satisfies ExitedEvent);
				session.event("terminated");
			}, function(error: unknown) {
				listed?.end(1);

				const { message } = error as Error;

				span.error("the program couldn't be run", { "error": message });
				session.print("stderr", message + "\n");
				session.event("exited", { "exitCode": 1, "error": message } satisfies ExitedEvent);
				session.event("terminated");
			});
		});

		return undefined;
	},
	// (a program is one thread)
	"threads": function(session) {
		return {
			"threads": [
				{
					"id": 1,
					"name": session.vscode.workspace.asRelativePath(session.program ?? "")
				}
			]
		};
	},
	// (where it stopped, the statement about to run, then each call that led there: a function by its name, a module's top
	// level by its file)
	"stackTrace": function(session) {
		const { settings, program } = session;
		// (innermost first, so the editor's own program, outermost, leaves the rest their places)
		const calls = session.paused.calls.filter(({ file }) => settings.__enter === undefined || file !== program);

		return {
			"stackFrames": calls.map(function({ name, file, line }, index) {
				const path = session.vscode.workspace.asRelativePath(file);

				return {
					"id": index + 1,
					"name": name === ""
						? "(anonymous)"
						: name ?? path,
					"source": { "name": path, "path": file },
					"line": line + FIRST_LINE,
					"column": 1
				};
			}),
			"totalFrames": calls.length
		};
	},
	// (what the program sees where it stopped, or a caller where it called, asked of its worker, which answers while it
	// waits: a frame's id is its call's place in the stack, from 1)
	"scopes": async function(session, args) {
		return {
			"scopes": session.paused?.thread === undefined
				? await ask(session, SCOPES, args["frameId"] as number - 1)
				: []
		};
	},
	"variables": async function(session, args) {
		return {
			"variables": await ask(session, VARIABLES, args["variablesReference"] as number)
		};
	},
	// (what's typed in the Debug Console, watched, or under the pointer, in the call chosen in the Call Stack)
	"evaluate": async function(session, args) {
		const { expression, frameId, context } = args as { "expression": string; "frameId"?: number; "context"?: string };

		return evaluate(session, expression, frameId, context === "repl");
	},
	// (Set Value, on a variable or something watched)
	"setExpression": async function(session, args) {
		const { expression, value, frameId } = args as { "expression": string; "value": string; "frameId"?: number };
		const { result, variablesReference } = await evaluate(session, `${expression} = (${value}\n)`, frameId, true);

		return { "value": result, "variablesReference": variablesReference };
	},
	"continue": function(session) {
		resume(session, CONTINUE);

		return { "allThreadsContinued": true };
	},
	"next": function(session) {
		resume(session, STEP_OVER);

		return undefined;
	},
	"stepIn": function(session) {
		resume(session, STEP_INTO);

		return undefined;
	},
	"stepOut": function(session) {
		resume(session, STEP_OUT);

		return undefined;
	},
	// (to the stop before, as the program was there: its worker kept it, D-8)
	"stepBack": function(session) {
		const back = session.paused?.back ?? "The program isn't stopped.";

		if (back !== true) {
			throw new Error(back);
		}

		resume(session, STEP_BACK);

		return undefined;
	},
	// (at a call's stop, how the call goes, with the value it's given if it is, and the policy from then on if the answer
	// changed it: F-58)
	"decide": function(session, args) {
		const decision = args as unknown as Parameters<typeof answerAsk>[2];

		if (session.paused?.reason !== "capability") {
			throw new Error("The program isn't stopped at a call, so there's nothing to decide.");
		}

		answerAsk(session, session.paused, decision);
		session.policy = decision.policy ?? session.policy;
		goOn(session);
		session.then(function() {
			session.event("continued", { "threadId": 1, "allThreadsContinued": true });
			next(session);
		});

		return undefined;
	},
	// (Skip Waits, or waiting in real time again: F-47)
	"skipWaits": function(session, args) {
		if (session.skip === undefined) {
			throw new Error("The program isn't running.");
		}

		session.skip(args["skips"] === true);

		return undefined;
	},
	// (what's typed to the program, what's sent it on its channel, and its terminal's size)
	"stdin": function(session, args) {
		const { data, end } = args as unknown as StdinRequest;

		if (data !== "") {
			session.typed.say(data);
		}

		if (end === true) {
			session.typed.say(null);
		}

		return undefined;
	},
	"message": function(session, args) {
		session.sent.say(args as Channeled);

		return undefined;
	},
	"resize": function(session, args) {
		session.size = args as Resized["resized"];
		session.resize?.(session.size);

		return undefined;
	},
	// (asked while it runs: it stops as its next statement starts)
	"pause": function(session) {
		put(session, PAUSE);

		return undefined;
	},
	// (Stop: a program still running is stopped, and kept as stopped, and told as stopped while the session can still tell
	// it, as VS Code hears nothing of a session it's disconnecting)
	"terminate": function(session) {
		tellEnded(session, undefined);
		session.stop?.();

		return undefined;
	},
	// (the session's end: a program still running is stopped too)
	"disconnect": function(session) {
		session.stop?.();

		return undefined;
	}
};

// A session's adapter: VS Code hands it the session's requests, and it answers each and says what happened.
function adapterOf(vscode: typeof vscodeApi, debugged: vscodeApi.DebugSession, buffer: SharedArrayBuffer | undefined, hub: Hub, bablr: Bablr, runs: RunRegistry, span: Span): vscodeApi.DebugAdapter {
	const sent = new vscode.EventEmitter<vscodeApi.DebugProtocolMessage>();
	let seq = 0;
	let next: (() => void)[] = [];

	// (what's printed as fast as it comes is one event: VS Code carries each on its own, at about 0.1 ms)
	const soon = new MessageChannel();
	let printed: { "category": "stdout" | "stderr"; "output": string } | undefined;

	function send(message: Record<string, unknown>): void {
		flush();
		seq += 1;
		sent.fire({ "seq": seq, ...message });
	}

	function print(category: "stdout" | "stderr", output: string): void {
		if (printed?.category === category) {
			printed.output += output;

			return;
		}

		flush();
		printed = { "category": category, "output": output };
		soon.port2.postMessage(undefined);
	}

	function flush(): void {
		if (printed !== undefined) {
			const body = printed;

			printed = undefined;
			send({ "type": "event", "event": "output", "body": body });
		}
	}

	soon.port1.onmessage = flush;

	function respond(request: Request, answered: { "body": unknown } | { "failed": string }): void {
		send({
			"type": "response",
			"request_seq": request.seq,
			"command": request.command,
			"success": "body" in answered,
			..."body" in answered
				? { "body": answered.body }
				: { "message": answered.failed }
		});

		const after = next;

		next = [];

		for (const each of after) {
			each();
		}
	}

	const session: Session = {
		"vscode": vscode,
		"buffer": buffer,
		"hub": hub,
		"bablr": bablr,
		"runs": runs,
		"span": span,
		"settings": {},
		"typed": waiting(),
		"sent": waiting(),
		"breakpoints": { "files": {} },
		"control": new Int32Array(CONTROL_BYTES / Int32Array.BYTES_PER_ELEMENT),
		"asking": Promise.resolve(),
		"stops": [],
		"told": new Map(),
		"event": function(event, body) {
			send({ "type": "event", "event": event, "body": body });
		},
		"print": print,
		"valuesTo": () => valuesOf(vscode.commands, debugged, (event) => session.event("values", event)),
		"then": function(each) {
			next.push(each);
		}
	};

	return Object.assign(new vscode.Disposable(function() {
		sent.dispose();
		soon.port1.close();
		session.values?.close();
		span.end();
	}), {
		"onDidSendMessage": sent.event,
		"handleMessage": function(message: vscodeApi.DebugProtocolMessage) {
			const request = message as Request;

			if (request.type !== "request") {
				return;
			}

			const handler = REQUESTS[request.command];

			if (handler === undefined) {
				respond(request, { "failed": `The debugger doesn't do ${request.command}.` });

				return;
			}

			void (async function() {
				try {
					respond(request, { "body": await handler(session, request.arguments ?? {}) });
				} catch (error) {
					respond(request, {
						"failed": error instanceof Error
							? error.message
							: String(error)
					});
				}
			})();
		}
	});
}

export const debuggerExtension: OwnExtension = {
	"name": "debugger",
	"contributes": {
		"commands": [
			{
				"command": "editor.debug.skipWaits",
				"title": "Skip Waits",
				"category": "Debug",
				"icon": "$(rocket)",
				"enablement": "debugType == tsval"
			},
			{
				"command": "editor.debug.waitRealTime",
				"title": "Wait in Real Time",
				"category": "Debug",
				"icon": "$(watch)",
				"enablement": "debugType == tsval"
			}
		],
		"debuggers": [
			{
				"type": "tsval",
				"label": "Run",
				"languages": [
					"typescript",
					"javascript"
				],
				"configurationAttributes": {
					"launch": {
						"properties": {
							"program": {
								"type": "string",
								"description": "The file to run.",
								// eslint-disable-next-line no-template-curly-in-string -- VS Code's variable, for it to substitute
								"default": "${file}"
							},
							"args": {
								"type": "array",
								"items": { "type": "string" },
								"description": "What the program is given on its command line."
							},
							"cwd": {
								"type": "string",
								"description": "The folder it runs in, the workspace's if this isn't said."
							},
							"env": {
								"type": "object",
								"additionalProperties": { "type": "string" },
								"description": "Its environment variables, beside the .env in its folder."
							},
							"exceptions": {
								"type": "string",
								"enum": ["all", "uncaught"],
								"description": "Stop where the program throws, whether or not it catches it (all), or only what nothing catches (uncaught), beside what the Breakpoints view says."
							}
						}
					}
				}
			}
		],
		"breakpoints": [
			{
				"language": "typescript"
			},
			{
				"language": "javascript"
			}
		],
		"menus": {
			"debug/toolBar": [
				{
					"command": "editor.debug.skipWaits",
					"when": "debugType == tsval && !editor.skipWaits",
					"group": "navigation@10"
				},
				{
					"command": "editor.debug.waitRealTime",
					"when": "debugType == tsval && editor.skipWaits",
					"group": "navigation@10"
				}
			]
		}
	}
};

// F5 runs the open file under the debugger, in Run File's worker (D-3): a session of the debug type tsval, whose adapter
// runs in the workbench.
export function installDebugger(vscode: typeof vscodeApi, buffer: SharedArrayBuffer | undefined, hub: Hub, bablr: Bablr, runs: RunRegistry, parent: Logger): void {
	installDecide(vscode, parent);
	installPolicy(vscode);
	serveDriven(vscode, hub);
	hearStarted(vscode);

	// Skip Waits, on the debug toolbar while the run waits in real time, and Wait in Real Time while it skips them.
	for (const skips of [
		true,
		false
	]) {
		vscode.commands.registerCommand(skips
			? "editor.debug.skipWaits"
			: "editor.debug.waitRealTime", async function() {
			const session = vscode.debug.activeDebugSession;

			if (session?.type !== "tsval") {
				return;
			}

			await session.customRequest("skipWaits", { "skips": skips });
			await vscode.commands.executeCommand("setContext", "editor.skipWaits", skips);
		});
	}

	vscode.debug.onDidStartDebugSession(function() {
		void vscode.commands.executeCommand("setContext", "editor.skipWaits", false);
	});
	vscode.debug.registerDebugConfigurationProvider("tsval", {
		"resolveDebugConfigurationWithSubstitutedVariables": (_folder, config) => withSettings(vscode, config),
		// (F5 with no launch configuration runs the open file)
		"resolveDebugConfiguration": function(_folder, config) {
			if (config.type !== undefined) {
				return config;
			}

			const document = vscode.window.activeTextEditor?.document;

			if (document === undefined) {
				void vscode.window.showErrorMessage("Run runs the file open in the editor, and none is.");

				return undefined;
			}

			return {
				"type": "tsval",
				"request": "launch",
				"name": `Run ${vscode.workspace.asRelativePath(document.uri)}`,
				"program": document.uri.path
			};
		}
	});
	vscode.debug.registerDebugAdapterDescriptorFactory("tsval", {
		"createDebugAdapterDescriptor": function(session) {
			return new vscode.DebugAdapterInlineImplementation(adapterOf(vscode, session, buffer, hub, bablr, runs, parent.span("editor.debugger.session", { "name": session.name })));
		}
	});
}

if (isEntry(import.meta)) {
	const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
	const { EMPTY_POLICY, withRule } = await import("@brianjenkins94/util/silo/policy");

	const stop: Paused = { "calls": [], "reason": "breakpoint", "back": true };
	const session = {
		"control": new Int32Array(CONTROL_BYTES / Int32Array.BYTES_PER_ELEMENT),
		"asking": Promise.resolve(),
		"stops": [],
		"values": { "after": () => ({}) },
		"paused": stop,
		"then": function(each) {
			each();
		}
	} as Session;
	const word = () => session.control[0];

	// The Variables view asks a stopped program what it sees, and it's continued before it answers: that question, and the
	// one waiting behind it, fail, and the second is never put to the running program.
	const first = ask(session, SCOPES);
	const second = ask(session, VARIABLES, 1);

	await Promise.resolve();
	assert.equal(word(), SCOPES);
	resume(session, CONTINUE);
	await assert.rejects(first, { "message": WENT_ON });
	await assert.rejects(second, { "message": WENT_ON });
	assert.equal(word(), CONTINUE);

	// At its next stop, what the view asks is answered.
	session.paused = { ...stop };

	const third = ask(session, SCOPES);

	await Promise.resolve();
	await Promise.resolve();
	assert.equal(word(), SCOPES);
	session.answered([]);
	assert.deepEqual(await third, []);

	// A thread asks while the program is stopped, and is shown once that's gone on from. Answered, the thread is told and
	// the program isn't, and what another thread asks that the answer decided goes the same way, unasked. One still waiting
	// goes with its thread (D-73).
	{
		const shown: string[] = [];
		const answers: string[] = [];
		const gone = Promise.withResolvers<void>();
		const asks = (thread: string, resource: string): Paused => ({
			"calls": [],
			"reason": "capability",
			"back": "",
			"ask": {
				"capability": "fs:write",
				"callee": "fs.writeFileSync",
				"resource": resource,
				"resolved": true,
				"dangerous": true,
				"file": "/a.ts",
				"line": 0
			},
			"thread": {
				"answers": function({ verdict, policy }) {
					answers.push(`${thread} ${verdict} ${policy === undefined
						? ""
						: "from now on"}`.trim());
				},
				"gone": gone.promise
			}
		});
		const decide = REQUESTS["decide"];

		session.event = function(event, body) {
			shown.push(event === "ask"
				? `ask ${(body as { "resource": string }).resource}`
				: event);
		};

		session.paused = undefined;
		stoppedAt(session, { ...stop });
		stoppedAt(session, asks("one", "/out"));
		stoppedAt(session, asks("two", "/out"));
		stoppedAt(session, asks("three", "/other"));
		assert.deepEqual(shown, ["stopped"]);
		resume(session, CONTINUE);
		assert.equal(word(), CONTINUE);
		assert.deepEqual(shown, ["stopped", "stopped", "ask /out"]);
		session.control[0] = 0;
		decide(session, {
			"verdict": "allow",
			"decided": "always",
			"policy": withRule(EMPTY_POLICY, "fs:write", "/out", "allow")
		});
		assert.equal(word(), 0);
		assert.deepEqual(answers, ["one allow from now on", "two allow from now on"]);
		assert.deepEqual(shown.slice(3), ["continued", "stopped", "ask /other"]);
		await assert.rejects(ask(session, SCOPES), { "message": "A thread is stopped at its call, not the program, so there's nothing to show of it." });
		gone.resolve();
		await gone.promise;
		await Promise.resolve();
		assert.equal(session.paused, undefined);
		assert.deepEqual(shown.slice(6), ["continued"]);
	}

	// A breakpoint stops where a statement starts: on its own line, or else at the next in its function, and nowhere past
	// its function's last.
	{
		const { stopLine } = await import("almostnode/instrument");
		const { "default": ts } = await import("typescript");
		const shop = [
			"function total(",
			"	prices: number[]",
			"): number {",
			"	function tax(price: number) {",
			"		return price * 0.2;",
			"	}",
			"",
			"	return prices.map((price) => {",
			"		return price + tax(price);",
			"	}).length;",
			"}",
			"",
			"console.log(total([1]));",
			""
		];
		const file = ts.createSourceFile("shop.ts", shop.join("\n"), ts.ScriptTarget.Latest);

		assert.deepEqual(shop.map((_, index) => stopLine(file, index + 1)), [
			8,
			8,
			8,
			5,
			5,
			undefined,
			8,
			8,
			9,
			undefined,
			undefined,
			13,
			13,
			undefined
		]);
	}

	// A run that ends tells the Margin what its calls reached before it tells how it ended, so the Margin keeps two runs
	// that read different files apart (traces.ts's traceKey), and what it ran of each file, the program first.
	{
		const told: [string, unknown][] = [];
		const ending = {
			"program": "/src/read.ts",
			"told": new Map(),
			"values": { "after": () => ({}) },
			"event": function(event: string, body: unknown) {
				told.push([event, body]);
			}
		} as unknown as Session;
		const read = {
			"capability": "fs.read",
			"resource": "/src/a.txt",
			"how": "made",
			"calls": 1
		} as const;

		const once: { "start": [number, number]; "end": [number, number]; "count": number }[] = [
			{
				"start": [0, 0],
				"end": [0, 7],
				"count": 1
			}
		];

		tellEnded(ending, {
			"effects": [read],
			"covered": {
				"/src/path.ts": { "source": "path();", "statements": once },
				"/src/read.ts": { "source": "read();", "statements": once }
			}
		} as unknown as Ended);
		assert.deepEqual(told, [
			[
				"effects",
				{
					"effects": [read]
				}
			],
			[
				"coverage",
				{
					"file": "/src/read.ts",
					"source": "read();",
					"statements": once,
					"sites": [],
					"files": [
						{
							"file": "/src/path.ts",
							"source": "path();",
							"statements": once,
							"sites": []
						}
					]
				}
			],
			[
				"ended",
				{ "file": "/src/read.ts" }
			]
		]);
	}
}
