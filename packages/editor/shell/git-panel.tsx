/** @jsxImportSource preact */
import type { GitFileChange } from "@brianjenkins94/editor-api/git";
import type { Hub } from "@brianjenkins94/hub";
import type { ComponentChildren } from "preact";
import type { DiffRowInfo, Review, ReviewFile } from "../shared/git-hunks";
import type { FileProblems } from "./change-problems";
import { createRpcClient } from "@brianjenkins94/hub";
import { Fragment, render } from "preact";
import { useEffect, useReducer, useRef, useState } from "preact/hooks";
import { ProblemCounts, useChangeProblems } from "./change-problems";
import { commitAndPush, commitOnly } from "./commit";
import { shared, useStore } from "./feature";
import "theme/components/checkbox";
import "theme/components/textarea";
import "theme/components/button";
import "theme/components/badge";
import "theme/chrome";
import { gitPanelStyles } from "theme/styles/git-panel";
import { ghError, ghOk } from "theme/styles/shell";

gitPanelStyles();

interface DiffRow { "t": "ctx" | "add" | "del"; "text": string }

export interface DiffOverlay { "el": HTMLElement; "title": HTMLElement; "body": HTMLElement; "close": HTMLElement }

function plainRows(head: string, working: string, rows: DiffRowInfo[]): DiffRow[] {
	const [headLines, workingLines] = [head.split("\n"), working.split("\n")];

	return rows.flatMap((row): DiffRow[] => {
		const [left, right]: DiffRow[] = [{ "t": "del", "text": headLines[row.leftNo - 1] }, { "t": "add", "text": workingLines[row.rightNo - 1] }];

		const sides: Record<DiffRowInfo["type"], DiffRow[]> = { "ctx": [{ "t": "ctx", "text": workingLines[row.rightNo - 1] }], "add": [right], "del": [left], "mod": [left, right] };

		return sides[row.type];
	});
}

function collapse(rows: DiffRow[]): (DiffRow | { "t": "gap"; "text": string })[] {
	const out: (DiffRow | { "t": "gap"; "text": string })[] = [];
	let run: DiffRow[] = [];

	const flush = (): void => {
		if (run.length > 8) {
			out.push(run[0], run[1], run[2]);
			out.push({ "t": "gap", "text": `⋯ ${run.length - 6} unchanged` });
			out.push(run[run.length - 3], run[run.length - 2], run[run.length - 1]);
		} else {
			out.push(...run);
		}

		run = [];
	};

	for (const row of rows) {
		if (row.t === "ctx") {
			run.push(row);
		} else {
			flush();
			out.push(row);
		}
	}

	flush();

	return out;
}

function langFor(path: string): string {
	if (/\.(?:tsx|jsx)$/u.test(path)) {
		return "tsx";
	}

	if (/\.(?:ts|mts|cts)$/u.test(path)) {
		return "typescript";
	}

	if (/\.(?:js|mjs|cjs)$/u.test(path)) {
		return "javascript";
	}

	return path.endsWith(".json") ? "json" : "tsx";
}

const ROW_MARKS: Record<DiffRow["t"] | "gap", string> = { "add": "+", "del": "-", "gap": "", "ctx": " " };

function commitLabelOf(committing: boolean, pushing: boolean, allChecked: boolean, chosen: number, total: number): string {
	if (committing) {
		return pushing ? "Committing and pushing…" : "Committing…";
	}

	return `${allChecked ? "Commit all changes" : `Commit ${String(chosen)} of ${String(total)}`}${pushing ? " and push" : ""}`;
}

const prefersDark = (): boolean => window.matchMedia("(prefers-color-scheme: dark)").matches;

interface EditGroup { "label": string; "kind": string; "startLine": number; "endLine": number; "edits": number; "nodeIds": string[] }

const CHUNK_INFO = "gp-chunk-info wa-font-size-2xs wa-color-text-quiet";

const CHUNK_NOTES = { "loading": "Loading your edits…", "error": "Couldn't load your edits.", "empty": "No edits recorded since the last push." };

function Chunks({ path, rpc, onOpen }: { "path": string; "rpc": ReturnType<typeof createRpcClient>; "onOpen": (path: string) => void }) {
	const [state, setState] = useState<{ "status": "loading" | "error" | "empty" | "ready"; "groups"?: EditGroup[]; "folded"?: EditGroup[]; "bursts"?: number; "cosmetic"?: number }>({ "status": "loading" });
	const [unfolded, setUnfolded] = useState(false);
	const highlightRef = useRef<(range: { "start": number; "end": number } | null) => void>(() => undefined);

	useEffect(() => {
		let live = true;

		void import("./git-codehike").then(({ setDiffHighlight }) => {
			highlightRef.current = setDiffHighlight;
		}).catch(() => undefined);

		void (async () => {
			try {
				const result = await rpc.request("history.chunks", { "path": path }) as { "groups": EditGroup[]; "folded"?: EditGroup[]; "bursts": number; "cosmetic"?: number };
				const folded = result.folded ?? [];

				if (live) {
					setState(result.groups.length === 0 && folded.length === 0 ? { "status": "empty" } : { "status": "ready", "groups": result.groups, "folded": folded, "bursts": result.bursts, "cosmetic": result.cosmetic ?? 0 });
				}
			} catch {
				if (live) {
					setState({ "status": "error" });
				}
			}
		})();

		return () => {
			live = false;
		};
	}, [path, rpc]);

	if (state.status !== "ready") {
		return <div class="gp-chunks wa-stack wa-gap-0"><div class={CHUNK_INFO}>{CHUNK_NOTES[state.status]}</div></div>;
	}

	const groups = state.groups ?? [];
	const folded = state.folded ?? [];
	const cosmetic = state.cosmetic ?? 0;
	const edits = (state.bursts ?? 0) - cosmetic;
	const plural = (count: number, what: string): string => `${String(count)} ${what}${count === 1 ? "" : "s"}`;
	const row = (group: EditGroup, index: number) => (
		<div
			key={index}
			class="gp-chunk wa-cluster wa-flex-nowrap wa-gap-xs wa-align-items-baseline wa-border-radius-s wa-font-size-xs"
			onMouseEnter={() => { highlightRef.current({ "start": group.startLine, "end": group.endLine }); }}
			onMouseLeave={() => { highlightRef.current(null); }}
			onClick={() => { onOpen(path); }}
		>
			<span class="wa-font-size-3xs wa-text-lowercase wa-color-text-quiet">{group.kind}</span>

			<span class="gp-chunk-label wa-text-truncate">{group.label}</span>

			{group.edits > 1 && <wa-badge variant="neutral" appearance="outlined" title={`${String(group.edits)} bursts of editing touched this`}>{`${String(group.edits)} edits`}</wa-badge>}

			<span class="wa-font-size-2xs wa-color-text-quiet">{group.endLine > group.startLine ? `L${String(group.startLine)}–${String(group.endLine)}` : `L${String(group.startLine)}`}</span>
		</div>
	);

	return (
		<div class="gp-chunks wa-stack wa-gap-0">
			<div class={CHUNK_INFO}>{`${plural(groups.length, "change")} · ${plural(edits, "edit")}${cosmetic > 0 ? ` · ${String(cosmetic)} cosmetic` : ""}`}</div>

			{groups.map(row)}

			{folded.length > 0 && (
				<div class="gp-chunk wa-cluster wa-flex-nowrap wa-gap-xs wa-align-items-baseline wa-border-radius-s wa-font-size-xs wa-color-text-quiet" role="button" aria-expanded={unfolded} title="Edits that changed only whitespace or comments" onClick={() => { setUnfolded(!unfolded); }}>
					<span class="wa-font-size-2xs">{unfolded ? "▾" : "▸"}</span>

					<span class="gp-chunk-label wa-text-truncate">{`${plural(cosmetic, "cosmetic edit")}: whitespace, comments`}</span>
				</div>
			)}

			{unfolded && folded.map(row)}
		</div>
	);
}

const STATUS_VARIANTS: Record<GitFileChange["status"], string> = { "A": "success", "M": "warning", "D": "danger" };

function FileRow({ file, state, current, expanded, problems, onPick, onOpen, onToggleExpand, onDiscard }: {
	"file": GitFileChange;
	"problems"?: FileProblems;
	"state": "all" | "partial" | "off";
	"current": boolean;
	"expanded": boolean;
	"onPick": (checked: boolean) => void;
	"onOpen": () => void;
	"onToggleExpand": () => void;
	"onDiscard": () => void;
}) {
	const [armed, setArmed] = useState(false);
	const disarmRef = useRef<ReturnType<typeof setTimeout>>();

	const clickDiscard = (event: MouseEvent): void => {
		event.stopPropagation();

		if (!armed) {
			setArmed(true);
			disarmRef.current = setTimeout(() => {
				setArmed(false);
			}, 3000);

			return;
		}

		clearTimeout(disarmRef.current);
		setArmed(false);
		onDiscard();
	};

	const clickRow = (event: MouseEvent): void => {
		if ((event.target as HTMLElement).closest("wa-checkbox, .gp-discard, .gp-expand") === null) {
			onOpen();
		}
	};

	const clickExpand = (event: MouseEvent): void => {
		event.stopPropagation();
		onToggleExpand();
	};

	return (
		<div class="gp-file wa-cluster wa-flex-nowrap wa-gap-xs" aria-current={current} onClick={clickRow}>
			<wa-checkbox checked={state !== "off"} indeterminate={state === "partial"} onChange={(event: Event) => { onPick((event.target as HTMLInputElement).checked); }} />

			<wa-badge class="gp-status" variant={STATUS_VARIANTS[file.status]} appearance="filled">{file.status}</wa-badge>

			<span class="gp-name wa-text-truncate"><bdi dir="ltr">{file.path}</bdi></span>

			<ProblemCounts problems={problems} />

			<span class="wa-cluster wa-flex-nowrap wa-gap-2xs">
				<wa-button class="gp-expand" appearance="plain" size="small" title="Your edits" aria-label="Your edits" aria-expanded={expanded} onClick={clickExpand}>{expanded ? "▾" : "▸"}</wa-button>

				<wa-button class={"gp-discard" + (armed ? " armed" : "")} appearance="plain" size="small" variant="danger" title="Discard changes" aria-label="Discard changes" onClick={clickDiscard}>{armed ? "Discard?" : "⨯"}</wa-button>
			</span>
		</div>
	);
}

function GitPanel({ overlay, hub, headerEnd }: { "overlay": DiffOverlay; "hub": Hub; "headerEnd"?: ComponentChildren }) {
	const rpcRef = useRef<ReturnType<typeof createRpcClient>>();

	rpcRef.current ??= createRpcClient(hub);
	const rpc = rpcRef.current;

	const [files, setFiles] = useState<GitFileChange[]>([]);
	const problems = useChangeProblems(hub);
	const [selected, setSelected] = useState<string | undefined>(undefined);
	const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
	const [committing, setCommitting] = useState(false);
	const [outcome, setOutcome] = useState<{ "said": string; "failed": boolean } | undefined>(undefined);
	const { githubUser, boundRepo } = useStore(shared);
	const pushing = githubUser !== undefined && boundRepo !== undefined;
	const [, force] = useReducer((x: number) => x + 1, 0);

	const deselected = useRef(new Set<string>()).current;
	const unofferedSeen = useRef(new Set<string>()).current;
	const lineDeselect = useRef(new Map<string, Set<number>>()).current;
	const changedCount = useRef(new Map<string, number>()).current;
	const codehikeActive = useRef(false);
	const msgRef = useRef<HTMLElement>(null);

	const fileState = (path: string): FileState["state"] => {
		if (deselected.has(path)) {
			return "off";
		}

		const dropped = lineDeselect.get(path);
		const total = changedCount.get(path);

		if (dropped !== undefined && dropped.size > 0) {
			return total !== undefined && dropped.size >= total ? "off" : "partial";
		}

		return "all";
	};

	const isIncluded = (path: string): boolean => fileState(path) !== "off";

	const hideOverlay = (): void => {
		overlay.el.classList.remove("open");
		setSelected(undefined);
	};

	const renderPlain = (head: string, working: string, rows: DiffRowInfo[]): void => {
		const diff = document.createElement("div");

		diff.className = "sxs-plain";

		for (const row of collapse(plainRows(head, working, rows))) {
			const line = document.createElement("div");

			line.className = "sxs-plain-row " + row.t;
			line.textContent = ROW_MARKS[row.t] + row.text;
			diff.appendChild(line);
		}

		overlay.body.replaceChildren(diff);
	};

	const review = async (request: { "paths"?: string[]; "texts"?: boolean }): Promise<ReviewFile[]> => (await rpc.request("git.review", request, { "timeoutMs": 600_000 }) as Review).files;

	const showDiff = async (path: string): Promise<void> => {
		setSelected(path);

		const [shown] = await review({ "paths": [path], "texts": true });

		if (shown === undefined) {
			hideOverlay();

			return;
		}

		const { head = "", working = "", rows = [] } = shown;

		overlay.title.textContent = path;
		overlay.el.classList.add("open");

		changedCount.set(path, rows.filter((row) => row.type !== "ctx").length);

		try {
			const { mountDiff, setDiffHighlight } = await import("./git-codehike");

			setDiffHighlight(null);

			await mountDiff(overlay.body, {
				"docKey": path,
				"head": head,
				"working": working,
				"lang": langFor(path),
				"mode": prefersDark() ? "dark" : "light",
				"rows": rows,
				"deselectedRows": [...(lineDeselect.get(path) ?? [])],
				"onRowSelection": (dropped) => {
					if (dropped.length === 0) {
						lineDeselect.delete(path);
					} else {
						lineDeselect.set(path, new Set(dropped));
					}

					deselected.delete(path);
					force();
				},
				"onDiscardRows": async (hunkRows) => {
					await rpc.request("git.discard", { "path": path, "rows": hunkRows });
				}
			});
			codehikeActive.current = true;
		} catch {
			if (codehikeActive.current) {
				// eslint-disable-next-line require-atomic-updates -- overlay is the shell's fixed set of elements: nothing swaps it across the await
				overlay.title.textContent = path + " — diff unavailable";
			} else {
				renderPlain(head, working, rows);
			}
		}
	};

	const refresh = async (options?: { "timeoutMs": number }): Promise<void> => {
		const { "files": next } = await rpc.request("git.status", undefined, options) as { "files": GitFileChange[] };

		const stillChanged = (path: string): boolean => next.some((file) => file.path === path);

		for (const path of [...deselected]) {
			if (!stillChanged(path)) {
				deselected.delete(path);
			}
		}

		for (const path of [...unofferedSeen]) {
			if (!stillChanged(path)) {
				unofferedSeen.delete(path);
			}
		}

		for (const file of next) {
			if (file.offered === false && !unofferedSeen.has(file.path)) {
				unofferedSeen.add(file.path);
				deselected.add(file.path);
			}
		}

		for (const path of [...lineDeselect.keys()]) {
			if (!stillChanged(path)) {
				lineDeselect.delete(path);
				changedCount.delete(path);
			}
		}

		setFiles(next);

		setSelected((current) => {
			if (current !== undefined && !stillChanged(current)) {
				overlay.el.classList.remove("open");

				return undefined;
			}

			return current;
		});
	};

	const refreshLater = (): void => {
		refresh().catch(() => { /* the next git.changed refreshes */ });
	};

	useEffect(() => {
		overlay.close.addEventListener("click", hideOverlay);

		const off = hub.subscribe("git.changed", refreshLater);

		void (async () => {
			for (let attempt = 0; attempt < 20; attempt += 1) {
				try {
					await refresh({ "timeoutMs": 1500 });

					return;
				} catch {
					await new Promise((resolve) => {
						setTimeout(resolve, 500);
					});
				}
			}
		})();

		return () => {
			overlay.close.removeEventListener("click", hideOverlay);
			off();
		};
	}, []);

	useEffect(() => {
		if (selected !== undefined && files.some((file) => file.path === selected)) {
			void showDiff(selected);
		}
	}, [files]);

	useEffect(() => {
		const mq = window.matchMedia("(prefers-color-scheme: dark)");
		const onChange = (): void => {
			if (selected !== undefined) {
				void showDiff(selected);
			}
		};

		mq.addEventListener("change", onChange);

		return () => {
			mq.removeEventListener("change", onChange);
		};
	}, [selected]);

	const total = files.length;
	const chosen = files.filter((file) => isIncluded(file.path)).length;
	const anyPartial = files.some((file) => fileState(file.path) === "partial");
	const allChecked = total > 0 && chosen === total && !anyPartial;
	const someChecked = chosen > 0 && (chosen < total || anyPartial);

	const toggleAll = (checked: boolean): void => {
		deselected.clear();
		lineDeselect.clear();

		if (!checked) {
			for (const file of files) {
				deselected.add(file.path);
			}
		}

		force();
	};

	const pickFile = (path: string, checked: boolean): void => {
		lineDeselect.delete(path);

		if (checked) {
			deselected.delete(path);
		} else {
			deselected.add(path);
		}

		force();
	};

	const commit = async (): Promise<void> => {
		const message = ((msgRef.current as { "value"?: string } | null)?.value ?? "").trim();

		if (message === "") {
			msgRef.current?.focus();

			return;
		}

		const included = files.filter((file) => isIncluded(file.path));

		if (included.length === 0) {
			return;
		}

		setCommitting(true);
		setOutcome(undefined);

		try {
			const payload = included.map((file) => (fileState(file.path) === "partial" ? { "path": file.path, "except": [...lineDeselect.get(file.path) ?? []] } : { "path": file.path }));
			const done = pushing
				? await commitAndPush(rpc, message, `${boundRepo.owner}/${boundRepo.repo}`, payload)
				: await commitOnly(rpc, message, payload, githubUser === undefined ? "sign in with GitHub to push it" : "this workspace isn't a GitHub repository's");

			if (done.made !== undefined) {
				if (msgRef.current !== null) {
					(msgRef.current as { "value": string }).value = "";
				}

				lineDeselect.clear();
				changedCount.clear();
			}

			setOutcome({ "said": done.said, "failed": done.failed });
		} finally {
			setCommitting(false);
			refreshLater();
		}
	};

	const commitLabel = commitLabelOf(committing, pushing, allChecked, chosen, total);

	return (
		<div class="gp wa-stack wa-gap-0 wa-font-size-s">
			<div class="gp-head wa-split wa-flex-nowrap wa-gap-xs">
				<span class="wa-cluster wa-flex-nowrap wa-gap-xs">
					<wa-checkbox checked={allChecked} indeterminate={someChecked} title="Select all changes" aria-label="Select all changes" onChange={(event: Event) => { toggleAll((event.target as HTMLInputElement).checked); }} />

					<span>Changes</span>

					<span class="wa-color-text-normal wa-font-weight-semibold">{total}</span>
				</span>

				{headerEnd}
			</div>

			<div class="gp-files">
				{total === 0
					? <div class="gp-empty wa-text-center wa-color-text-quiet">No changes</div>
					: files.map((file) => (
							<Fragment key={file.path}>
								<FileRow
									file={file}
									state={fileState(file.path)}
									current={file.path === selected}
									expanded={expanded.has(file.path)}
									problems={problems.get(file.path)}
									onPick={(checked) => { pickFile(file.path, checked); }}
									onOpen={() => { void showDiff(file.path); }}
									onToggleExpand={() => {
										setExpanded((open) => {
											const next = new Set(open);

											if (!next.delete(file.path)) {
												next.add(file.path);
											}

											return next;
										});
									}}
									onDiscard={() => { void rpc.request("git.discard", { "path": file.path }); }}
								/>

								{expanded.has(file.path) && <Chunks path={file.path} rpc={rpc} onOpen={(path) => { void showDiff(path); }} />}
							</Fragment>
						))}
			</div>

			<div class="gp-commit wa-stack wa-gap-xs">
				<wa-textarea ref={msgRef} rows={2} resize="vertical" placeholder="Summary — describe your changes" />

				<wa-button variant="brand" disabled={chosen === 0 || committing} onClick={() => { void commit(); }}>{commitLabel}</wa-button>

				{outcome !== undefined && <span class={`wa-caption-2xs ${outcome.failed ? ghError() : ghOk()}`} role="status">{outcome.said}</span>}
			</div>
		</div>
	);
}

export function renderGitPanel(container: HTMLElement, overlay: DiffOverlay, hub: Hub, headerEnd?: ComponentChildren): void {
	render(<GitPanel overlay={overlay} hub={hub} headerEnd={headerEnd} />, container);
}
