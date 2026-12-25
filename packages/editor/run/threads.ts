import type { Hub } from "@brianjenkins94/hub";
import type { Effect } from "@brianjenkins94/util/silo/evidence";
import type { Answered } from "../capabilities/gate";
import type { Paused, Threading, ThreadStarted, ThreadTold } from "./worker";
import { kindOf } from "../capabilities/gate";

interface Going { "calls": Paused["calls"]; "hears"?: (message: unknown) => void; "unlink": () => void; "gone": PromiseWithResolvers<void> }

// A run's threads, as the page has them: each linked to the hub on its own, and what it asks put to the person where the
// program started it, whatever the program does meanwhile (D-73).
export function threadsOf(hub: Hub, paused: ((at: Paused) => void) | undefined, say: (message: ThreadTold | { "reply": number; "came": Answered }) => void): { "said": (said: Omit<ThreadStarted, "begins"> | Threading | { "threadEnded": number }) => void; "effects": () => Effect[]; "stop": () => void } {
	const threads = new Map<number, Going>();
	const effects = new Map<string, Effect>();

	function start({ thread, calls }: Omit<ThreadStarted, "begins">): void {
		const going: Going = { "calls": calls, "gone": Promise.withResolvers(), "unlink": () => undefined };

		threads.set(thread, going);
		going.unlink = hub.link({
			"send": function(message) {
				say({ "thread": thread, "tells": { "hub": message } });
			},
			"listen": function(hears) {
				going.hears = hears;

				return function() {
					going.hears = undefined;
				};
			}
		});
	}

	function end(thread: number): void {
		const going = threads.get(thread);

		threads.delete(thread);
		going?.unlink();
		going?.gone.resolve();
	}

	function heard({ thread, threadSaid }: Threading): void {
		const going = threads.get(thread);

		if ("effects" in threadSaid) {
			// (one that's ended told them before it did)
			for (const effect of threadSaid.effects) {
				effects.set(`${thread} ${kindOf(effect)}`, effect);
			}
		} else if ("hub" in threadSaid) {
			going?.hears?.(threadSaid.hub);
		} else if (going !== undefined) {
			const { asks, reply } = threadSaid;
			const [{ file, line }] = going.calls;
			const answers = (answered: Answered): void => {
				say({ "reply": reply, "came": answered });
			};

			// (where nothing can ask, it's denied)
			if (paused === undefined) {
				answers({ "verdict": "deny", "decided": "policy" });

				return;
			}

			paused({
				"calls": going.calls,
				"reason": "capability",
				"back": "Step Back goes to where a statement starts, and a thread stopped at its call, not the program.",
				"ask": { ...asks, "file": file, "line": line },
				"thread": { "answers": answers, "gone": going.gone.promise }
			});
		}
	}

	return {
		"said": function(said) {
			if ("threadEnded" in said) {
				end(said.threadEnded);
			} else if ("threadSaid" in said) {
				heard(said);
			} else {
				start(said);
			}
		},
		"effects": () => [...effects.values()],
		"stop": function() {
			for (const thread of [...threads.keys()]) {
				end(thread);
			}
		}
	};
}
