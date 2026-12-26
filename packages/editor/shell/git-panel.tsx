/** @jsxImportSource preact */
import type { GitFileChange } from "@brianjenkins94/editor-api/git";
import type { Hub } from "@brianjenkins94/hub";
import type { InlineForm } from "@brianjenkins94/inline-form";
import type { ComponentChildren } from "preact";
import type { DiffRowInfo, Review, ReviewFile } from "../shared/git-hunks";
import { diffView } from "@brianjenkins94/diff-view";
import { createRpcClient } from "@brianjenkins94/hub";
import { iconButton } from "@brianjenkins94/icon-button";
import { titledPane } from "@brianjenkins94/titled-pane";
import { render } from "preact";
import { useEffect, useReducer, useRef, useState } from "preact/hooks";
import { overlay } from "theme/styles/shell";
import { commitAndPush, commitOnly, pushWaiting } from "./commit";
import { shared, useStore } from "./feature";
import { testsNeeded } from "./tests-needed";
import "@brianjenkins94/file-row";
import "@brianjenkins94/inline-form";
import "@brianjenkins94/status-line";
import "theme/components/checkbox";
import "theme/components/button";
import "theme/chrome";

// A file's diff, over `over`, closed until one's shown.
function diffOver(over: HTMLElement) {
	const view = diffView({});
	const close = iconButton({ "icon": "chevron-right", "label": "Close diff" });
	const pane = titledPane({ "actions": [close], "children": [view] });

	pane.classList.add(overlay().className);
	pane.hidden = true;
	over.append(pane);

	return { "pane": pane, "view": view, "close": close };
}

const changedRows = (rows: DiffRowInfo[]) => [...rows.keys()].filter((at) => rows[at].type !== "ctx");

function commitLabelOf(pushing: boolean, allChecked: boolean, chosen: number, total: number): string {
	return `${allChecked
		? "Commit all changes"
		: `Commit ${String(chosen)} of ${String(total)}`}${pushing ? " and push" : ""}`;
}

function GitPanel({ diff, needed, hub, headerEnd }: { "diff": ReturnType<typeof diffOver>; "needed": HTMLElement; "hub": Hub; "headerEnd"?: ComponentChildren }) {
	const rpcRef = useRef<ReturnType<typeof createRpcClient>>(undefined);

	rpcRef.current ??= createRpcClient(hub);
	const rpc = rpcRef.current;

	const [files, setFiles] = useState<GitFileChange[]>([]);
	const [selected, setSelected] = useState<string | undefined>(undefined);
	const [busy, setBusy] = useState<"commit" | "push" | undefined>(undefined);
	const [outcome, setOutcome] = useState<{ "said": string; "failed": boolean } | undefined>(undefined);
	// (commits waiting to be pushed, D-34)
	const [waiting, setWaiting] = useState(0);
	const { githubUser, boundRepo } = useStore(shared);
	const pushing = githubUser !== undefined && boundRepo !== undefined;
	const [, force] = useReducer<number, void>((x) => x + 1, 0);

	const deselected = useRef(new Set<string>()).current;
	const unofferedSeen = useRef(new Set<string>()).current;
	// (with every change turned off, one listed since is off too: what's picked is what the person picked)
	const listed = useRef({ "paths": new Set<string>(), "picked": true }).current;
	const lineDeselect = useRef(new Map<string, Set<number>>()).current;
	const changedCount = useRef(new Map<string, number>()).current;
	const formRef = useRef<InlineForm>(null);
	const neededRef = useRef<HTMLDivElement>(null);

	const fileState = (path: string): "all" | "some" | "none" => {
		if (deselected.has(path)) {
			return "none";
		}

		const dropped = lineDeselect.get(path);
		const total = changedCount.get(path);

		if (dropped !== undefined && dropped.size > 0) {
			return total !== undefined && dropped.size >= total
				? "none"
				: "some";
		}

		return "all";
	};

	const isIncluded = (path: string): boolean => fileState(path) !== "none";

	const hideOverlay = (): void => {
		diff.pane.hidden = true;
		setSelected(undefined);
	};

	const leftOutOf = (path: string, rows: DiffRowInfo[]): number[] => (deselected.has(path)
		? changedRows(rows)
		: [...lineDeselect.get(path) ?? []]);

	// The diff that's open, as what's picked of its file now has it.
	const showPicked = (): void => {
		const { change } = diff.view;

		if (selected !== undefined && change !== undefined) {
			diff.view.change = { ...change, "leftOut": leftOutOf(selected, change.rows) };
		}
	};

	const review = async (request: { "paths"?: string[]; "texts"?: boolean }): Promise<ReviewFile[]> => (await rpc.request("git.review", request, { "timeoutMs": 600_000 }) as Review).files;

	const showDiff = async (path: string): Promise<void> => {
		setSelected(path);

		const [shown] = await review({
			"paths": [path],
			"texts": true
		});

		if (shown === undefined) {
			hideOverlay();

			return;
		}

		const { head = "", working = "", rows = [] } = shown;

		changedCount.set(path, changedRows(rows).length);
		diff.pane.setAttribute("heading", path);
		diff.pane.hidden = false;
		diff.view.setAttribute("name", path);
		diff.view.change = { "before": head, "after": working, "rows": rows, "leftOut": leftOutOf(path, rows) };
	};

	const refresh = async (options?: { "timeoutMs": number }): Promise<void> => {
		const { "files": next } = await rpc.request("git.status", undefined, options) as { "files": GitFileChange[] };

		setWaiting(await (rpc.request("git.waiting", undefined, options) as Promise<number | undefined>).then((count) => count ?? 0, () => 0));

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

		for (const { path } of next) {
			if (!listed.picked && !listed.paths.has(path)) {
				deselected.add(path);
			}
		}

		listed.paths = new Set(next.map(({ path }) => path));

		for (const path of [
			...lineDeselect.keys()
		]) {
			if (!stillChanged(path)) {
				lineDeselect.delete(path);
				changedCount.delete(path);
			}
		}

		setFiles(next);

		setSelected((current) => {
			if (current !== undefined && !stillChanged(current)) {
				diff.pane.hidden = true;

				return undefined;
			}

			return current;
		});
	};

	const refreshLater = (): void => {
		refresh().catch(() => { /* the next git.changed refreshes */ });
	};

	useEffect(() => {
		neededRef.current.append(needed);
		diff.close.addEventListener("click", hideOverlay);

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
			diff.close.removeEventListener("click", hideOverlay);
			off();
		};
	}, []);

	useEffect(() => {
		if (selected !== undefined && files.some((file) => file.path === selected)) {
			void showDiff(selected);
		}
	}, [files]);

	useEffect(() => {
		const { view } = diff;

		const onPick = (event: Event): void => {
			const { detail } = event as CustomEvent<number[]>;

			if (detail.length === 0) {
				lineDeselect.delete(selected);
			} else {
				lineDeselect.set(selected, new Set(detail));
			}

			deselected.delete(selected);
			force();
		};

		const onDiscard = (event: Event): void => {
			void rpc.request("git.discard", { "path": selected, "rows": (event as CustomEvent<number[]>).detail });
		};

		view.addEventListener("pick", onPick);
		view.addEventListener("discard", onDiscard);

		return () => {
			view.removeEventListener("pick", onPick);
			view.removeEventListener("discard", onDiscard);
		};
	}, [selected]);

	const total = files.length;
	const chosen = files.filter((file) => isIncluded(file.path)).length;
	const anyPartial = files.some((file) => fileState(file.path) === "some");
	const allChecked = total > 0 && chosen === total && !anyPartial;
	const someChecked = chosen > 0 && (chosen < total || anyPartial);

	const toggleAll = (checked: boolean): void => {
		deselected.clear();
		lineDeselect.clear();
		listed.picked = checked;

		if (!checked) {
			for (const file of files) {
				deselected.add(file.path);
			}
		}

		showPicked();
		force();
	};

	const pickFile = (path: string, checked: boolean): void => {
		lineDeselect.delete(path);

		if (checked) {
			deselected.delete(path);
		} else {
			deselected.add(path);
		}

		if (path === selected) {
			showPicked();
		}

		force();
	};

	const commit = async (message: string): Promise<void> => {
		const included = files.filter((file) => isIncluded(file.path));

		if (included.length === 0) {
			return;
		}

		setBusy("commit");
		setOutcome(undefined);

		try {
			const payload = included.map((file) => (fileState(file.path) === "some"
				? {
						"path": file.path,
						"except": [
							...lineDeselect.get(file.path) ?? []
						]
					}
				: { "path": file.path }));
			const done = pushing
				? await commitAndPush(rpc, message, `${boundRepo.owner}/${boundRepo.repo}`, payload)
				: await commitOnly(rpc, message, payload, githubUser === undefined
						? "sign in with GitHub to push it"
						: "this workspace isn't a GitHub repository's");

			if (done.made !== undefined) {
				formRef.current.value = "";
				lineDeselect.clear();
				changedCount.clear();
			}

			setOutcome({ "said": done.said, "failed": done.failed });
		} finally {
			setBusy(undefined);
			refreshLater();
		}
	};

	const push = async (): Promise<void> => {
		setBusy("push");
		setOutcome(undefined);

		try {
			const done = await pushWaiting(rpc, `${boundRepo.owner}/${boundRepo.repo}`);

			setOutcome({ "said": done.said, "failed": done.failed });
		} finally {
			setBusy(undefined);
			refreshLater();
		}
	};

	return (
		<titled-pane heading="Changes" note={String(total)}>
			<wa-checkbox slot="start" checked={allChecked} indeterminate={someChecked} title="Select all changes" aria-label="Select all changes" onChange={(event: Event) => { toggleAll((event.target as HTMLInputElement).checked); }} />

			<span slot="actions">{headerEnd}</span>

			<div>
				<div ref={neededRef} hidden={total === 0} />

				{total === 0
					? <p class="wa-text-center wa-caption-s">No changes</p>
					: files.map((file) => (
							<file-row
								key={file.path}
								path={file.path}
								change={file.status}
								picked={fileState(file.path)}
								current={file.path === selected}
								onpick={({ detail }: CustomEvent<boolean>) => { pickFile(file.path, detail); }}
								onopen={() => { void showDiff(file.path); }}
								ondiscard={() => { void rpc.request("git.discard", { "path": file.path }); }}
							/>
						))}
			</div>

			<div slot="footer" class="wa-stack wa-gap-xs">
				<inline-form
					ref={formRef}
					label="Commit message"
					label-hidden
					multiline
					placeholder="Summary — describe your changes"
					action={commitLabelOf(pushing, allChecked, chosen, total)}
					disabled={chosen === 0 || busy !== undefined}
					busy={busy === "commit"}
					onsend={({ detail }: CustomEvent<string>) => { void commit(detail); }}
				/>

				{pushing && waiting > 0 && (
					<wa-button size="s" loading={busy === "push"} disabled={busy !== undefined} onClick={() => { void push(); }}>
						{`Push ${String(waiting)} commit${waiting === 1
							? ""
							: "s"}`}
					</wa-button>
				)}

				<status-line text={outcome?.said} variant={outcome?.failed === true ? "danger" : "success"} />
			</div>
		</titled-pane>
	);
}

// The changes panel in `container`, a file's diff over `over`.
export function renderGitPanel(container: HTMLElement, over: HTMLElement, hub: Hub, headerEnd?: ComponentChildren): void {
	render(<GitPanel diff={diffOver(over)} needed={testsNeeded(hub)} hub={hub} headerEnd={headerEnd} />, container);
}
