import type * as vscodeApi from "vscode";
import { fs } from "@zenfs/core";
import { runInSession } from "../../run/session";

// What a server asks its folder's plugins, and what they answer, nothing in it where none of them does.
export type Asked = { "specifier": string; "importer"?: string } | { "method": string; "url": string; "headers": Record<string, string> };

export interface Answered { "id"?: string; "code"?: string; "status"?: number; "headers"?: Record<string, string>; "body"?: string | Uint8Array; "error"?: string }

const CONFIGS = [
	"vite.config.ts",
	"vite.config.mts",
	"vite.config.js",
	"vite.config.mjs"
];

// A folder's plugins, from its vite.config.ts, or the one given: the config runs as a program does, kept as a run of its own,
// from the first thing it's asked until it's stopped (run/vite.ts, which its `vite` is).
export function createPagePlugins(vscode: typeof vscodeApi, folder: string, say: (text: string) => void, given?: string) {
	const config = given ?? CONFIGS.map((name) => `${folder}/${name}`).find((file) => fs.existsSync(file));
	const stopped = Promise.withResolvers<void>();
	const waiting = new Map<number, PromiseWithResolvers<Answered>>();
	let running: Promise<BroadcastChannel> | undefined;
	let ended: Error | undefined;
	let asked = 0;

	async function start(): Promise<BroadcastChannel> {
		const name = `editor.vite.${crypto.randomUUID()}`;
		const channel = new BroadcastChannel(name);
		const listening = Promise.withResolvers<BroadcastChannel>();

		channel.addEventListener("message", function({ data }: MessageEvent<{ "listening": true } | { "id": number; "answered": Answered }>) {
			if ("listening" in data) {
				listening.resolve(channel);

				return;
			}

			waiting.get(data.id)?.resolve(data.answered);
			waiting.delete(data.id);
		});

		void runInSession(vscode, config, {
			"title": "vite",
			"running": {
				"cwd": folder,
				"env": { "EDITOR_VITE": name },
				"log": function(line) {
					say(line + "\n");
				},
				"write": function(_stream, text) {
					say(text);
				},
				"stopped": stopped.promise
			}
		}, { "noDebug": true, "quiet": true }).then((ended) => (ended !== undefined && "error" in ended
			? `: ${ended.error}`
			: "."), (error: unknown) => `: ${String(error)}`).then(function(why) {
			ended = new Error(`${config} ended, so its plugins answer nothing${why}`);

			channel.close();
			listening.reject(ended);

			for (const { reject } of waiting.values()) {
				reject(ended);
			}
		});

		return listening.promise;
	}

	return {
		"ask": async function(question: Asked): Promise<Answered> {
			if (config === undefined) {
				return {};
			}

			running ??= start();

			const channel = await running;

			if (ended !== undefined) {
				throw ended;
			}

			const answer = Promise.withResolvers<Answered>();

			asked += 1;
			waiting.set(asked, answer);
			channel.postMessage({ "id": asked, "asked": question });

			const answered = await answer.promise;

			if (answered.error !== undefined) {
				throw new Error(answered.error);
			}

			return answered;
		},
		"stop": () => { stopped.resolve(); }
	};
}
