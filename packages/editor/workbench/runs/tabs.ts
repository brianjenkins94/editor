import { instance } from "../../shared/instance";

// How a file is kept where every tab of this workspace sees it: this browser's copy taken where another tab's is newer, and
// this tab's saved.
export interface SharedFiles { "refresh": (path: string) => Promise<void>; "save": (path: string) => Promise<void> }

const kept: { "files"?: SharedFiles; "instance": string } = { "instance": instance ?? "" };

export function shareFiles(files: SharedFiles): void {
	kept.files = files;
}

// (an editor on another's files takes turns with it)
export function takeTurnsWith(other: string): void {
	kept.instance = other;
}

// A change to a file that adds to what's there, as a run's is, made by one tab at a time (F-99): each tab has a copy of the
// workspace, and saves a file whole, so one that hadn't what another saved would drop it.
export async function adding<T>(path: string, add: () => Promise<T>): Promise<T> {
	const { files } = kept;
	const lock = `editor.workspace-file.${kept.instance}.${path}`;

	return navigator.locks.request(lock, async function() {
		await files?.refresh(path);

		const added = await add();

		await files?.save(path);

		return added;
	});
}

// What other tabs have added under a folder, before it's read whole.
export async function refreshed(folder: string): Promise<void> {
	await kept.files?.refresh(folder);
}
