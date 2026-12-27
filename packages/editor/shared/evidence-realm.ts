export function evidenceRealm(tag, maxHits, stopReportMs, createSampler) {
	const modules = new Map();
	const marks = new Map();
	const stops = new Map();
	let stopTimer;

	function shown(value) {
		try {
			if (typeof value === "string") {
				return value.length > 500
					? JSON.stringify(value.slice(0, 500)) + "… (" + String(value.length) + " characters)"
					: JSON.stringify(value);
			}

			if (typeof value === "function") {
				return "ƒ " + value.name;
			}

			if (typeof value === "bigint") {
				return String(value) + "n";
			}

			if (Array.isArray(value)) {
				return "Array(" + String(value.length) + ")";
			}

			if (typeof Element !== "undefined" && value instanceof Element) {
				return "<" + value.tagName.toLowerCase() + (value.id === ""
					? ""
					: "#" + value.id) + [...value.classList].map((name) => "." + name).join("") + ">";
			}

			if (typeof Event !== "undefined" && value instanceof Event) {
				return value.constructor.name + " " + value.type;
			}

			if (typeof value === "object" && value !== null) {
				return Object.getPrototypeOf(value)?.constructor?.name ?? "Object";
			}

			return String(value);
		} catch {
			return "?";
		}
	}

	// (a worker's editor is in its name, as is the run host's frame's, which can't reach its page; a window's is found up its
	// frames, each editor's top naming itself)
	function editorOf() {
		try {
			const told = /\(editor ([^)]+)\)/u.exec((globalThis as { "name"?: string }).name)?.[1];

			if (told !== undefined) {
				return told;
			}

			const names = [];

			for (let frame: Window & { "__editor"?: string } = window; ; frame = frame.parent) {
				if (frame.parent === frame || new URLSearchParams(frame.location.search).has("instance")) {
					frame.__editor ??= Math.random().toString(36).slice(2, 10).padEnd(8, "0");
					names.unshift(frame.__editor);
				}

				if (frame.parent === frame) {
					return names.join("/");
				}
			}
		} catch {
			return "shared";
		}
	}

	const realm = (tag === ""
		? editorOf() + ":"
		: tag) + Math.random().toString(36).slice(2);
	let channel;
	// (a preview's page, or one of an editor in another, as a spec's is: what a run's profile is of. Its workers aren't: each
	// is a thread of its own, and would need a sampler of its own)
	const sampler = typeof document !== "undefined" && (tag !== "" || realm.slice(0, realm.indexOf(":")).includes("/"))
		? createSampler()
		: undefined;
	const word = sampler?.word;

	// Where its time went: each statement it was on, where that is, and for how long.
	function took() {
		const ms = sampler?.took;

		return ms === undefined
			? []
			: [
					...modules.values()
				].flatMap(({ file, version, statements, first }) => statements.flatMap(({ start }, index) => (ms[first + index] > 0
					? [
							{
								"file": file,
								"version": version,
								"line": start[0],
								"character": start[1],
								"ms": ms[first + index]
							}
						]
					: [])));
	}

	const api = {
		"realm": realm,
		"shown": shown,
		"ran": function() {
			const ran = {};

			for (const { file, statements } of modules.values()) {
				for (const { start, end, count } of statements) {
					if (count > 0) {
						(ran[file] ??= []).push([start[0], end[0]]);
					}
				}
			}

			return ran;
		},
		"versions": function(ran) {
			const versions = {};

			for (const { file, version } of modules.values()) {
				if (ran[file] !== undefined) {
					versions[file] = version;
				}
			}

			return versions;
		},
		"module": function(file, version, table) {
			const key = file + "\0" + version;
			let known = modules.get(key);

			if (known === undefined) {
				known = {
					"file": file,
					"version": version,
					"first": sampler?.numbers(table.length) ?? 0,
					"statements": table.map(([kind, startLine, startCharacter, endLine, endCharacter]) => ({
						"kind": kind,
						"start": [startLine, startCharacter],
						"end": [endLine, endCharacter],
						"count": 0
					}))
				};
				modules.set(key, known);
			}

			const { first, statements } = known;

			return {
				"s": sampler === undefined
					? function(site) {
						statements[site].count += 1;
					}
					: function(site) {
						statements[site].count += 1;

						if (word[0] === 0) {
							sampler.begin(first + site);
						} else {
							word[0] = first + site;
						}
					},
				"p": function(at, scope, self, where) {
					const stopKey = file + "\0" + version + "\0" + at.join(",");
					const stop = stops.get(stopKey) ?? {
						"file": file,
						"version": version,
						"at": at,
						"where": where,
						"hits": [],
						"count": 0
					};
					const values = [];

					try {
						for (const [name, value] of Object.entries(scope())) {
							values.push([
								name,
								shown(value)
							]);
						}
					} catch {
						// (a binding still in its dead zone is left out)
					}

					try {
						const me = self();

						if (me !== undefined && me !== globalThis) {
							values.push([
								"this",
								shown(me)
							]);
						}
					} catch {
						// (`this` before super() is left out)
					}

					const event = globalThis.event?.type;

					stop.count += 1;
					stop.hits = [
						...stop.hits,
						{
							"n": stop.count,
							...typeof event === "string"
								? { "event": event }
								: {},
							"values": values
						}
					].slice(-maxHits);
					stops.set(stopKey, stop);
					stopTimer ??= setTimeout(function() {
						stopTimer = undefined;

						try {
							channel?.postMessage({
								"answer": "stops",
								"realm": realm,
								"stops": [
									...stops.values()
								].map(({ count, ...each }) => each)
							});
						} catch {
							// (a closed channel tells no one)
						}
					}, stopReportMs);
				}
			};
		},
		"mark": function(id) {
			if (!marks.has(id)) {
				marks.set(id, new Map([...modules].map(([key, { statements }]) => [
					key,
					statements.map(({ count }) => count)
				])));
			}
		},
		// (asked by name without the mark, the realm started since it was set: all it ran is since)
		"since": function(id, named = false) {
			const before = marks.get(id) ?? (named
				? new Map()
				: undefined);

			if (before === undefined) {
				return undefined;
			}

			marks.delete(id);

			const ran = {};

			for (const [key, { file, statements }] of modules) {
				const was = before.get(key) ?? [];

				statements.forEach(function({ start, end, count }, index) {
					if (count > (was[index] ?? 0)) {
						(ran[file] ??= []).push([start[0], end[0]]);
					}
				});
			}

			return ran;
		},
		"publish": function() {
			try {
				channel?.postMessage({
					"answer": "published",
					"realm": realm,
					"took": took(),
					"modules": [
						...modules.values()
					].map(({ file, version, statements }) => ({
						"file": file,
						"version": version,
						"counts": statements.map(({ count }) => count),
						"statements": statements.map(({ start, end }) => [
							...start,
							...end
						])
					}))
				});
			} catch {
				// (a closed channel tells no one)
			}
		},
		"quiet": function() {
			channel?.close();
			channel = undefined;
		},
		"evidence": () => [
			...modules.values()
		]
	};

	try {
		channel = new BroadcastChannel("editor.coverage");
		channel.unref?.();
		channel.onmessage = function({ data }) {
			if (data?.ask === "realms") {
				channel.postMessage({ "answer": data.nonce, "realm": realm });
			} else if (data?.ask === "ran" && data.realms?.includes(realm)) {
				const ran = api.ran();

				channel.postMessage({
					"answer": data.nonce,
					"realm": realm,
					"ran": ran,
					"versions": api.versions(ran),
					"took": took()
				});
			} else if (data?.ask === "evidence") {
				const known = new Set(data.known ?? []);

				channel.postMessage({
					"answer": data.nonce,
					"realm": realm,
					"modules": [
						...modules.values()
					].map(({ file, version, statements }) => ({
						"file": file,
						"version": version,
						"counts": statements.map(({ count }) => count),
						...known.has(realm + "\0" + file + "\0" + version)
							? {}
							: {
									"statements": statements.map(({ start, end }) => [
										...start,
										...end
									])
								}
					}))
				});
			} else if (data?.ask === "mark") {
				if (realm.startsWith(data.editor + ":") || realm.startsWith("shared:")) {
					api.mark(data.id);
					channel.postMessage({ "answer": data.nonce, "realm": realm });
				}
			} else if (data?.ask === "since") {
				const ran = api.since(data.id, data.realms?.includes(realm) === true);

				if (ran !== undefined) {
					channel.postMessage({
						"answer": data.nonce,
						"realm": realm,
						"ran": ran,
						"versions": api.versions(ran)
					});
				}
			}
		};

		channel.postMessage({ "answer": "hello", "realm": realm });
	} catch {
		// (a realm without BroadcastChannel counts, and answers no one)
	}

	try {
		globalThis.addEventListener?.("pagehide", function() {
			api.publish();
		});
	} catch {
		// (a realm without events publishes nothing as it goes)
	}

	return api;
}
