// What a realm ran, by file, and the version of each of those files: its blob oid as the build compiled it.
export interface RealmAnswer { "realm": string; "ran"?: Record<string, [number, number][]>; "versions"?: Record<string, string> }

export const CHANNEL = "editor.coverage";

// (how long a question to whoever's there is heard, and how long named realms have to answer: they end it sooner)
const LISTEN_MS = 1000;
const NAMED_MS = 5000;

// A mark set in every realm as a command starts: `stop`, as it finishes, gives the realms that set it and those that
// started since, as each says hello, to ask what ran since by name.
export function markRealms(id: string): { "stop": () => string[] } {
	const channel = new BroadcastChannel(CHANNEL);
	const nonce = crypto.randomUUID();
	const realms = new Set<string>();

	channel.addEventListener("message", function(event: MessageEvent<{ "answer"?: string; "realm"?: string }>) {
		const { answer, realm } = event.data;

		if (typeof realm === "string" && (answer === nonce || answer === "hello")) {
			realms.add(realm);
		}
	});
	channel.postMessage({ "ask": "mark", "id": id, "nonce": nonce });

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
export function watchRealms(tag = ""): { "realms": () => string[]; "stop": () => void } {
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

interface Published { "answer": "published"; "realm": string; "modules": { "file": string; "version": string; "counts": number[]; "statements": number[][] }[] }

// What a realm ran, as it says when it goes (a page reloading, or closing), when it's one whose name starts with `tag`.
export function onPublished(tag: string, listener: (answer: RealmAnswer) => void): () => void {
	const channel = new BroadcastChannel(CHANNEL);

	channel.addEventListener("message", function(event: MessageEvent<Published>) {
		const { answer, realm, modules } = event.data;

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

		listener({ "realm": realm, "ran": ran, "versions": versions });
	});

	return function() {
		channel.close();
	};
}
