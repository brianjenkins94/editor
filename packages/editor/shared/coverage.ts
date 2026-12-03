export interface RealmAnswer { "realm": string; "ran"?: Record<string, [number, number][]> }

const CHANNEL = "editor.coverage";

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

export function linesRan(answers: RealmAnswer[], ran: Record<string, number[]> = {}): Record<string, number[]> {
	const lines = Object.fromEntries(Object.entries(ran).map(([file, started]) => [file, new Set(started)]));

	for (const answer of answers) {
		for (const [file, statements] of Object.entries(answer.ran ?? {})) {
			for (const [line] of statements) {
				(lines[file] ??= new Set()).add(line);
			}
		}
	}

	return Object.fromEntries(Object.entries(lines).map(([file, started]) => [file, [...started].toSorted((one, other) => one - other)]));
}
