// What a page's modules saw (F-87): each value as it's made, in its call and its turn of the loops around it. A function
// keeps its last calls, and a call each place's last values, and no more of either are taken between two tellings, so what
// runs often costs its page little. It says which files it has, and tells the values of those its editor shows, as each is
// shown. Runs in the page, as text (shared/evidence-runtime.ts).
export function valuesRealm({ realm, shown }) {
	const KEPT_CALLS = 10;
	const KEPT_VALUES = 20;
	const TOLD_EVERY_MS = 250;
	// (not the channel every realm listens to for its coverage: each would be given a copy of all this)
	const channel = new BroadcastChannel("editor.coverage.values");
	const asked = new BroadcastChannel("editor.coverage");
	const known = new Map<string, any>();
	const changed = new Set<any>();
	const loaded: string[] = [];
	let shows = new Set<string>();
	let telling;
	let round = 0;
	let ids = 0;
	let order = 0;

	function say(message) {
		try {
			channel.postMessage({ ...message, "realm": realm });
		} catch {
			// (a closed channel tells no one)
		}
	}

	function tell() {
		clearTimeout(telling);
		telling = undefined;
		round += 1;

		if (loaded.length > 0) {
			say({ "answer": "loaded", "files": loaded.splice(0) });
		}

		for (const { file, version, places, functions, top } of changed) {
			const calls = functions.flatMap((each) => each.calls);

			if (shows.has(file)) {
				say({
					"answer": "values",
					"file": file,
					"version": version,
					"calls": calls.map(({ id, of }) => ({ "id": id, "name": of.name, "line": of.line, "at": of.at })),
					"values": [
						top,
						...calls
					].flatMap(({ id, seen }) => [
						...seen
					].flatMap(([place, { values }]) => values.map((value) => ({ ...places[place], ...value, "call": id })))).toSorted((one, other) => one.order - other.order)
				});
			}
		}

		changed.clear();
	}

	function touched(module) {
		changed.add(module);
		telling ??= setTimeout(tell, TOLD_EVERY_MS);
	}

	// (whether another may be taken before the next telling)
	function taken(from, most) {
		if (from.round !== round) {
			from.round = round;
			from.taken = 0;
		}

		from.taken += 1;

		return from.taken <= most;
	}

	for (const each of [channel, asked]) {
		(each as unknown as { "unref"?: () => void }).unref?.();
	}

	asked.onmessage = function({ data }) {
		if (data?.ask !== "show" || !realm.startsWith(data.pages)) {
			return;
		}

		const before = shows;

		shows = new Set(data.files);

		for (const file of shows.difference(before)) {
			if (known.has(file)) {
				changed.add(known.get(file));
			}
		}

		tell();
	};
	// (what's shown is asked for before there's any of it to tell)
	say({ "answer": "loaded", "files": [] });
	globalThis.addEventListener?.("pagehide", tell);

	return function(file, version, places, functions) {
		const module = {
			"file": file,
			"version": version,
			"places": places,
			"functions": functions.map((each) => ({ ...each, "calls": [], "round": 0, "taken": 0 })),
			"top": { "id": 0, "seen": new Map(), "loops": [] }
		};

		known.set(file, module);
		loaded.push(file);
		touched(module);

		return {
			// A function called, or the module itself: what its values are told with, or nothing if they aren't taken.
			"c": function(index) {
				if (index === undefined) {
					return module.top;
				}

				const of = module.functions[index];

				if (!taken(of, KEPT_CALLS)) {
					return undefined;
				}

				ids += 1;

				const call = { "id": ids, "of": of, "seen": new Map(), "loops": [] };

				of.calls.push(call);

				if (of.calls.length > KEPT_CALLS) {
					of.calls.shift();
				}

				touched(module);

				return call;
			},
			// A loop's next turn, after those of the loops it's in.
			"t": function(call, index, outer) {
				if (call === undefined) {
					return undefined;
				}

				let loop = call.loops[index];

				if (loop === undefined || loop.outer !== outer) {
					loop = { "outer": outer, "turn": -1 };
					call.loops[index] = loop;
				}

				loop.turn += 1;

				return outer === undefined
					? [loop.turn]
					: [...outer, loop.turn];
			},
			// A value, given back as it was.
			"v": function(place, call, turns, value) {
				if (call === undefined) {
					return value;
				}

				let seen = call.seen.get(place);

				if (seen === undefined) {
					seen = { "values": [], "round": 0, "taken": 0 };
					call.seen.set(place, seen);
				}

				if (taken(seen, KEPT_VALUES)) {
					order += 1;
					seen.values.push({
						"value": places[place].kind === "branch"
							? value
								? "0"
								: "1"
							: shown(value),
						"turns": turns ?? [],
						"order": order
					});

					if (seen.values.length > KEPT_VALUES) {
						seen.values.shift();
					}

					touched(module);
				}

				return value;
			}
		};
	};
}
