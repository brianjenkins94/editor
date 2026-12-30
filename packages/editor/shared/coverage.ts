import type { LiveCall, LiveValue } from "@brianjenkins94/editor-api";

// What a realm ran, by file, and the version of each of those files: its blob oid as the build compiled it.
export interface RealmAnswer { "realm": string; "ran"?: Record<string, [number, number][]>; "versions"?: Record<string, string>; "took"?: Took[] }

// How long a run was on a statement, in ms, where that starts in its file (from 0), and the file's version, where its realm
// knows it (shared/sampler.ts).
export interface Took { "file": string; "version"?: string; "line": number; "character": number; "ms": number }

export const CHANNEL = "editor.coverage";
const VALUES = "editor.coverage.values";

// (how long a question to whoever's there is heard, and how long named realms have to answer: they end it sooner)
const LISTEN_MS = 1000;
const NAMED_MS = 5000;

// A realm's name starts with its editor's, then a colon. An editor in another, as a spec's preview is, is named under
// it: `<outer>/<inner>`. A realm that's no one editor's, the service worker, is `shared`.
export function ownEditor(): string {
	const own = (Reflect.get(globalThis, "__evidence") as { "realm": string } | undefined)?.realm;

	return own === undefined
		? "shared"
		: own.slice(0, own.indexOf(":"));
}

// What's in the name of a realm that can't look up its frames, a worker or a frame in a process of its own.
export function editorsName(): string {
	return `(editor ${ownEditor()})`;
}

// A worker can't look up its frames, so each one `scope` starts has its editor in its name. (not in its address: a chunk
// that imports its worker back, as a run's do, would load a second one)
export function nameWorkers(scope: { "Worker": typeof Worker }): void {
	const editor = editorsName();

	scope.Worker = new Proxy(scope.Worker, {
		"construct": (target, [url, options]: [string | URL, WorkerOptions?], newTarget) => Reflect.construct(target, [
			url,
			{
				...options,
				"name": options?.name === undefined
					? editor
					: `${options.name} ${editor}`
			}
		], newTarget) as Worker
	});
}

// The workers the workbench starts, and the extension host, which its frame starts once it has asked what to load. The
// host names the workers its extensions start after itself.
export function nameEditorsWorkers(): void {
	nameWorkers(window);
	window.addEventListener("message", function(event: MessageEvent<{ "type"?: string } | null>) {
		if (event.origin === location.origin && event.source !== null && event.data?.type === "vscode.bootstrap.nls") {
			nameWorkers(event.source as Window & typeof globalThis);
		}
	}, true);
}

// A mark set in each of this editor's realms, and the shared ones, as a command starts: `stop`, as it finishes, gives
// the realms that set it and those that started since, as each says hello, to ask what ran since by name.
export function markRealms(id: string): { "stop": () => string[] } {
	const channel = new BroadcastChannel(CHANNEL);
	const nonce = crypto.randomUUID();
	const realms = new Set<string>();
	const editor = ownEditor();

	channel.addEventListener("message", function(event: MessageEvent<{ "answer"?: string; "realm"?: string }>) {
		const { answer, realm } = event.data;

		if (typeof realm === "string" && (answer === nonce || (answer === "hello" && realm.startsWith(editor + ":")))) {
			realms.add(realm);
		}
	});
	channel.postMessage({ "ask": "mark", "id": id, "editor": editor, "nonce": nonce });

	return {
		"stop": function() {
			channel.close();

			return [...realms];
		}
	};
}

// What the realms answer: a question to `realms` by name ends when each has.
export async function askRealms(question: Record<string, unknown> & { "realms"?: string[] }): Promise<RealmAnswer[]> {
	const channel = new BroadcastChannel(CHANNEL);
	const nonce = crypto.randomUUID();
	const heard: RealmAnswer[] = [];
	const { promise, resolve } = Promise.withResolvers<void>();
	const waiting = new Set(question.realms);

	channel.addEventListener("message", (event: MessageEvent<RealmAnswer & { "answer"?: string }>) => {
		if (event.data.answer === nonce) {
			heard.push(event.data);
			waiting.delete(event.data.realm);

			if (question.realms !== undefined && waiting.size === 0) {
				resolve();
			}
		}
	});
	channel.postMessage({ ...question, "nonce": nonce });

	if (question.realms !== undefined && waiting.size === 0) {
		resolve();
	}

	const timer = setTimeout(resolve, question.realms === undefined
		? LISTEN_MS
		: NAMED_MS);

	await promise;
	clearTimeout(timer);
	channel.close();

	return heard;
}

// The realms started since, whose names start with `tag`, as each says hello: those gone since (a page closed) drop out.
// Without one, this editor's and those of the editors in it.
export function watchRealms(tag = ownEditor()): { "realms": () => string[]; "stop": () => void } {
	const channel = new BroadcastChannel(CHANNEL);
	const realms = new Set<string>();
	const own = (Reflect.get(globalThis, "__evidence") as { "realm": string } | undefined)?.realm;

	channel.addEventListener("message", function(event: MessageEvent<{ "answer"?: string; "realm"?: string }>) {
		const { answer, realm } = event.data;

		if (typeof realm !== "string" || !realm.startsWith(tag) || realm === own) {
			return;
		}

		if (answer === "hello") {
			realms.add(realm);
		} else if (answer === "published") {
			realms.delete(realm);
		}
	});

	return {
		"realms": () => [...realms],
		"stop": function() {
			channel.close();
		}
	};
}

export function versionsOf(answers: RealmAnswer[], versions: Record<string, string> = {}): Record<string, string> {
	return Object.assign({}, versions, ...answers.map((answer) => answer.versions ?? {})) as Record<string, string>;
}

export function linesRan(answers: RealmAnswer[], ran: Record<string, number[]> = {}): Record<string, number[]> {
	const lines = Object.fromEntries(Object.entries(ran).map(([file, started]) => [
		file,
		new Set(started)
	]));

	for (const answer of answers) {
		for (const [file, statements] of Object.entries(answer.ran ?? {})) {
			for (const [line] of statements) {
				(lines[file] ??= new Set()).add(line);
			}
		}
	}

	return Object.fromEntries(Object.entries(lines).map(([file, started]) => [
		file,
		[...started].toSorted((one, other) => one - other)
	]));
}

interface Published { "answer": "published"; "realm": string; "took"?: Took[]; "modules": { "file": string; "version": string; "counts": number[]; "statements": number[][] }[] }

// What a realm ran, as it says when it goes (a page reloading, or closing), when it's one whose name starts with `tag`.
export function onPublished(tag: string, listener: (answer: RealmAnswer) => void): () => void {
	const channel = new BroadcastChannel(CHANNEL);

	channel.addEventListener("message", function(event: MessageEvent<Published>) {
		const { answer, realm, modules, took } = event.data;

		if (answer !== "published" || !realm.startsWith(tag)) {
			return;
		}

		const ran: Record<string, [number, number][]> = {};
		const versions: Record<string, string> = {};

		for (const { file, version, counts, statements } of modules) {
			const lines = statements.filter((_, index) => counts[index] > 0).map(([startLine, , endLine]) => [startLine, endLine] as [number, number]);

			if (lines.length > 0) {
				ran[file] = lines;
				versions[file] = version;
			}
		}

		listener({ "realm": realm, "ran": ran, "versions": versions, "took": took ?? [] });
	});

	return function() {
		channel.close();
	};
}

// What the pages of one server ran, each of their realms named after its `tag`: those that went as they said it, and those
// still there as they're asked. A page that went before a save ran the version before, which is left out.
export function watchPages(tag: string): { "ran": () => Promise<{ "answers": RealmAnswer[]; "versions": Record<string, string>; "took": Took[] }>; "stop": () => void } {
	const went: RealmAnswer[] = [];
	const watching = watchRealms(tag);
	const unheard = onPublished(tag, function(answer) {
		went.push(answer);
	});

	return {
		"ran": async function() {
			const realms = watching.realms();
			const all = [
				...went,
				...realms.length > 0
					? await askRealms({ "ask": "ran", "realms": realms })
					: []
			];
			const versions = versionsOf(all);

			return {
				"answers": all.map((answer) => ({
					...answer,
					"ran": Object.fromEntries(Object.entries(answer.ran ?? {}).filter(([file]) => answer.versions?.[file] === versions[file]))
				})),
				"versions": versions,
				"took": all.flatMap((answer) => answer.took ?? []).filter((each) => each.version === versions[each.file])
			};
		},
		"stop": function() {
			unheard();
			watching.stop();
		}
	};
}

// What a page's module has seen lately, as its realm tells it (shared/values-realm.ts): the last calls of each of its
// functions, with the last values of each place in them.
export interface PageValues { "file": string; "version": string; "calls": LiveCall[]; "values": LiveValue[] }

type Told = { "realm": string } & (({ "answer": "values" } & PageValues) | { "answer": "loaded"; "files": string[] });

// The files each realm whose name starts with `tag` has loaded, as it says them.
export function onLoaded(tag: string, listener: (files: string[]) => void): () => void {
	const channel = new BroadcastChannel(VALUES);

	channel.addEventListener("message", function({ data }: MessageEvent<Told>) {
		if (data.answer === "loaded" && data.realm.startsWith(tag)) {
			listener(data.files);
		}
	});

	return function() {
		channel.close();
	};
}

// The values of the files `shown` gives, as each realm whose name starts with `tag` tells them: a page draws and works all
// the time, and what no one sees of it would keep the editor busy. `reshown` says they've changed, and one shown since is
// told as it is.
export function onValues(tag: string, shown: () => string[], listener: (values: PageValues) => void): { "reshown": () => void; "stop": () => void } {
	const channel = new BroadcastChannel(VALUES);
	const asking = new BroadcastChannel(CHANNEL);
	const reshown = (): void => {
		asking.postMessage({ "ask": "show", "pages": tag, "files": shown() });
	};

	// (one that starts says what it's loaded, and is told what's shown)
	const unloaded = onLoaded(tag, reshown);

	channel.addEventListener("message", function({ data }: MessageEvent<Told>) {
		if (data.answer === "values" && data.realm.startsWith(tag)) {
			listener(data);
		}
	});

	return {
		"reshown": reshown,
		"stop": function() {
			unloaded();
			channel.close();
			asking.close();
		}
	};
}
