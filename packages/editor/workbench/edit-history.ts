import type { Hub } from "@brianjenkins94/hub";
import type { Logger } from "@brianjenkins94/util/logger";
import type * as vscodeApi from "vscode";
import type { WorkspaceChange } from "../shared/workspace-changes";
import type { Bablr, EditGroup } from "./bablr";
import { failureText } from "@brianjenkins94/editor-api/failures";
import { LOADING } from "@brianjenkins94/editor-api/git";
import { serve } from "@brianjenkins94/hub";
import { LOCAL_DIR } from "@brianjenkins94/util/silo/layout";
import { fs } from "@zenfs/core";
import { WORKSPACE_CHANGED } from "../shared/workspace-changes";
import * as engine from "./git-engine";

const DIR = "/workspace";
const CLASSIFIABLE = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/u;
const BURST_IDLE_MS = 600;
const UNRECORDED = /^(?:\.git|\.silo)(?:\/|$)|(?:^|\/)node_modules(?:\/|$)/u;
const MOST_BYTES = 512 * 1024;
const strict = new TextDecoder("utf-8", { "fatal": true });

interface AutomergeDoc { "text": string; "gone"?: boolean }
interface AutomergeApi {
	"init": () => AutomergeDoc;
	"change": (doc: AutomergeDoc, message: string, mutate: (draft: AutomergeDoc) => void) => AutomergeDoc;
	"updateText": (draft: AutomergeDoc, path: string[], value: string) => void;
	"save": (doc: AutomergeDoc) => Uint8Array;
	"load": (bytes: Uint8Array) => AutomergeDoc;
	"getHistory": (doc: AutomergeDoc) => { "change": { "message"?: string; "time": number; "actor": string }; "snapshot": AutomergeDoc }[];
}

let amPromise: Promise<AutomergeApi> | undefined;

async function automerge(): Promise<AutomergeApi> {
	amPromise ??= import("@automerge/automerge") as unknown as Promise<AutomergeApi>;

	return amPromise;
}

const HISTORY = `${DIR}/${LOCAL_DIR}/edit-history`;

export async function readHistory(path: string): Promise<Uint8Array | null> {
	try {
		const data = await fs.promises.readFile(`${HISTORY}/${encodeURIComponent(path)}.bin`);

		return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
	} catch {
		return null;
	}
}

export async function writeHistory(path: string, bytes: Uint8Array): Promise<void> {
	await fs.promises.mkdir(HISTORY, { "recursive": true });
	await fs.promises.writeFile(HISTORY + "/" + encodeURIComponent(path) + ".bin", bytes);
}

const recorded = (path: string): boolean => !UNRECORDED.test(path);

function repoRelative(uri: vscodeApi.Uri): string | undefined {
	if (uri.scheme !== "file" || !uri.path.startsWith(DIR + "/")) {
		return undefined;
	}

	const path = uri.path.slice(DIR.length + 1);

	return recorded(path)
		? path
		: undefined;
}

async function textOnDisk(path: string): Promise<string | null | undefined> {
	try {
		const data = await fs.promises.readFile(`${DIR}/${path}`);

		return data.byteLength > MOST_BYTES || data.includes(0) ? undefined : strict.decode(data);
	} catch (error) {
		return (error as { "code"?: string }).code === "ENOENT" ? null : undefined;
	}
}

export function installEditHistory(vscode: typeof vscodeApi, hub: Hub, bablr: Bablr, log: Logger): void {
	const docs = new Map<string, AutomergeDoc>();
	const timers = new Map<string, ReturnType<typeof setTimeout>>();

	hub.subscribe("workbench.openProject", (data) => {
		if ((data as { "replace"?: boolean } | null)?.replace === true) {
			docs.clear();
		}
	});

	const load = async (path: string): Promise<AutomergeDoc> => {
		const AM = await automerge();
		const saved = await readHistory(path);
		const head = await engine.headContent(path);
		let doc = saved === null
			? undefined
			: AM.load(saved);

		if (doc === undefined || doc.text === head) {
			doc = AM.change(AM.init(), "seed", (draft) => {
				draft.text = head;
			});
		}

		docs.set(path, doc);

		return doc;
	};

	const loading = new Map<string, Promise<AutomergeDoc>>();
	const docFor = async (path: string): Promise<AutomergeDoc> => {
		const existing = docs.get(path);

		if (existing !== undefined) {
			return existing;
		}

		const pending = loading.get(path) ?? load(path);

		loading.set(path, pending);

		try {
			return await pending;
		} finally {
			loading.delete(path);
		}
	};

	const flushNow = async (path: string, text: string, gone = false): Promise<void> => {
		const AM = await automerge();
		const doc = await docFor(path);

		if (doc.text === text && (doc.gone === true) === gone) {
			return;
		}

		const next = AM.change(doc, gone ? "deleted" : "burst", (draft) => {
			AM.updateText(draft, ["text"], text);

			if (gone) {
				draft.gone = true;
			} else if (draft.gone !== undefined) {
				delete draft.gone;
			}
		});

		docs.set(path, next);

		try {
			await writeHistory(path, AM.save(next));
		} catch (error) {
			log.error("edit-history persist failed", {
				"path": path,
				"error": failureText(error)
			});
		}
	};

	const flushing = new Map<string, Promise<void>>();
	const flush = async (path: string, text: string, gone = false): Promise<void> => {
		const next = (flushing.get(path) ?? Promise.resolve()).then(async () => flushNow(path, text, gone));

		flushing.set(path, next.catch(() => undefined));

		return next;
	};

	const typing = new Map<string, string>();
	const schedule = (path: string, text: string): void => {
		const pending = timers.get(path);

		if (pending !== undefined) {
			clearTimeout(pending);
		}

		typing.set(path, text);
		timers.set(path, setTimeout(() => {
			timers.delete(path);
			typing.delete(path);
			void flush(path, text).catch((error: unknown) => {
				log.error("edit-history flush failed", {
					"path": path,
					"error": failureText(error)
				});
			});
		}, BURST_IDLE_MS));
	};

	vscode.workspace.onDidChangeTextDocument((event) => {
		const path = repoRelative(event.document.uri);

		if (path !== undefined && event.contentChanges.length > 0) {
			const text = event.document.getText();

			if (text.length <= MOST_BYTES) {
				schedule(path, text);
			}
		}
	});

	vscode.workspace.onWillSaveTextDocument((event) => {
		const path = repoRelative(event.document.uri);
		const pending = path === undefined
			? undefined
			: timers.get(path);

		if (path !== undefined && pending !== undefined) {
			clearTimeout(pending);
			timers.delete(path);
			typing.delete(path);
			void flush(path, event.document.getText()).catch((error: unknown) => {
				log.error("edit-history will-save flush failed", {
					"path": path,
					"error": failureText(error)
				});
			});
		}
	});

	vscode.workspace.onDidSaveTextDocument((document) => {
		const path = repoRelative(document.uri);

		if (path !== undefined) {
			const pending = timers.get(path);

			if (pending !== undefined) {
				clearTimeout(pending);
				timers.delete(path);
				typing.delete(path);
			}

			void flush(path, document.getText()).catch((error: unknown) => {
				log.error("edit-history save-flush failed", {
					"path": path,
					"error": failureText(error)
				});
			});
		}
	});

	const written = new Set<string>();
	let writing: ReturnType<typeof setTimeout> | undefined;

	const followWrites = async (): Promise<void> => {
		const paths = [...written];

		written.clear();

		if (fs.existsSync(`${DIR}/${LOADING}`)) {
			return;
		}

		await log.span("editor.workbench.edit-history.written", { "count": paths.length }, async (span) => {
			const { staged, unstaged } = await engine.status(paths);
			const changed = new Set([...staged, ...unstaged].map((change) => change.path));
			const unsaved = new Set(vscode.workspace.textDocuments.filter((document) => document.isDirty).map((document) => repoRelative(document.uri)));
			let flushed = 0;

			for (const path of paths) {
				if (unsaved.has(path) || timers.has(path) || !(changed.has(path) || docs.has(path) || await readHistory(path) !== null)) {
					continue;
				}

				const text = await textOnDisk(path);

				if (text !== undefined) {
					await flush(path, text ?? "", text === null);
					flushed += 1;
				}
			}

			span.end({ "flushed": flushed });
		});
	};

	hub.subscribe(WORKSPACE_CHANGED, (data) => {
		for (const change of data as WorkspaceChange[]) {
			const path = change.path.startsWith(`${DIR}/`) ? change.path.slice(DIR.length + 1) : undefined;

			if (path !== undefined && recorded(path)) {
				written.add(path);
			}
		}

		if (written.size > 0) {
			clearTimeout(writing);
			writing = setTimeout(() => {
				void followWrites().catch((error: unknown) => {
					log.error("edit-history: following written files failed", { "error": failureText(error) });
				});
			}, BURST_IDLE_MS);
		}
	});

	const sinceCommit = async (path: string): Promise<{ "chain": string[]; "lastTime": number }> => {
		const AM = await automerge();
		const doc = await docFor(path);
		const head = await engine.headContent(path);
		const history = AM.getHistory(doc);

		let base = 0;

		for (let index = 0; index < history.length; index += 1) {
			if (history[index].snapshot.text === head) {
				base = index;
			}
		}

		return {
			"chain": history.slice(base).map((entry) => entry.snapshot.text),
			"lastTime": history.at(-1)?.change.time ?? 0
		};
	};

	serve(hub, "history.chunks", async (args): Promise<{ "groups": EditGroup[]; "bursts": number; "lastTime": number }> => {
		const path = (args as { "path"?: string } | null)?.path;

		if (typeof path !== "string" || !CLASSIFIABLE.test(path)) {
			return { "groups": [], "bursts": 0, "lastTime": 0 };
		}

		return log.span("editor.workbench.edit-history.chunks", { "path": path }, async (span) => {
			const pending = timers.get(path);
			const text = typing.get(path);

			if (pending !== undefined && text !== undefined) {
				clearTimeout(pending);
				timers.delete(path);
				typing.delete(path);
				void flush(path, text).catch(() => undefined);
			}

			await flushing.get(path);

			const { chain, lastTime } = await sinceCommit(path);

			if (chain.length <= 1) {
				return { "groups": [], "bursts": 0, "lastTime": 0 };
			}

			const { groups, bursts } = await bablr.editGroups(chain);

			span.end({ "count": groups.length, "bursts": bursts });

			return { "groups": groups, "bursts": bursts, "lastTime": lastTime };
		});
	});

	log.info("edit history installed");
}
