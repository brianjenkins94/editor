// What a realm ran, by file, and the version of each of those files: its blob oid as the build compiled it.
export interface RealmAnswer { "realm": string; "ran"?: Record<string, [number, number][]>; "versions"?: Record<string, string> }

export const CHANNEL = "editor.coverage";

const LISTEN_MS = 1000;

export function tellRealms(message: Record<string, unknown>): void {
	const channel = new BroadcastChannel(CHANNEL);

	channel.postMessage(message);
	channel.close();
}

export async function askRealms(question: Record<string, unknown>): Promise<RealmAnswer[]> {
	const channel = new BroadcastChannel(CHANNEL);
	const nonce = crypto.randomUUID();
	const heard: RealmAnswer[] = [];

	channel.addEventListener("message", (event: MessageEvent<RealmAnswer & { "answer"?: string }>) => {
		if (event.data.answer === nonce) {
			heard.push(event.data);
		}
	});
	channel.postMessage({ ...question, "nonce": nonce });
	await new Promise((resolve) => {
		setTimeout(resolve, LISTEN_MS);
	});
	channel.close();

	return heard;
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
