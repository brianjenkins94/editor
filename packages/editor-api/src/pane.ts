/**
 * Pane views (packages/editor/ARCHITECTURE.md, *Extension points* 4): a tab in the pane beside every editor, whose content an
 * extension provides as data — drawn by the editor level with the code it's about, in the pane's one look, and moving
 * with it.
 *
 * - Declare a view in your manifest: `"contributes": { "paneViews": [{ "id": "myView", "label": "My view", "title": … }] }`
 *   — or `"into": "margin"` to add to the editor's Margin rather than have a tab of your own.
 * - Provide it with the command `<id>.paneView`: the editor runs it with a file's URI (a string) whenever the view is
 *   shown, the file is, or the file changes, and draws the `PaneContent` it answers (or nothing, for `undefined`).
 * - Tell the editor it changed with `refreshPane(vscode.commands, id, uri?)` — every file's, or one's. Tell it as you
 *   activate too, if you may have something for a file already shown: it asked before your command was there.
 *
 * Each item says where it is (`at`), and the editor works out the lines that is now — so it follows its code through
 * edits and reformats: a line range in the file as it is, a span reference (`./annotations`'s `refer`), or an offset
 * range in a text that ran (what a debugger reports). A provider never computes lines from a text that ran itself.
 */

import type { SpanRef } from "./spans";

/** VS Code's command shape: run on a click — `disabled`, shown but not offered (its `tooltip` says why). */
export interface PaneCommand { "title": string; "command": string; "arguments"?: unknown[]; "tooltip"?: string; "disabled"?: boolean }

/** A button: a command, and — `more` — a menu beside it of the ways it can go (Allow: this call, this run, always). */
export type PaneAction = PaneCommand & { "more"?: PaneCommand[] };

/** Where an item is: lines (0-based, inclusive) in the file as it is now; a span reference, followed as the code moves; or
 *  `[start, end)` offsets in `source`, a text that ran, followed from it to the file as it is now. */
export type PaneAt = { "lines": [number, number] } | { "ref": SpanRef } | { "ran": { "source": string; "start": number; "end": number } };

/** A cell of a row: its text, styled by its kind (a value's type; `branch` the arm a condition took; `set` a value set
 *  by hand or a rule; `skip` a call skipped; `given` what a rule gives in a value's place); `title` on hover; `command`
 *  run on a click; `picked` drawn held. */
export interface PaneCell { "text": string; "kind"?: "number" | "string" | "boolean" | "object" | "error" | "undefined" | "branch" | "set" | "skip" | "given"; "title"?: string; "command"?: PaneCommand; "picked"?: boolean }

/** A word of a block's sentence that can be another: `choices`, a command each, in a menu; or anything typed (submitted to
 *  `submit` with the text as its last argument). */
export interface PaneBlank { "text": string; "choices"?: PaneCommand[]; "input"?: { "value": string; "placeholder"?: string; "submit": PaneCommand } }

/** A block, a line tall, coloured by its `kind`: `icon` one of theme/icons', its sentence, words and blanks to fill,
 *  `title` on hover, and what it `needs` where something's missing. `holds`: other items can be in it, from its first
 *  line to its last. */
export interface PaneBlock { "sentence": (string | PaneBlank)[]; "icon"?: string; "kind"?: "event" | "question" | "action" | "code"; "title"?: string; "needs"?: string; "holds"?: true }

/** What was done with a block (`PaneContent.drop`'s last argument): `block`, an item's id, or `entry`, one of the
 *  library's, goes `into` the item or group with that id, before the block that's `index` there now, or last. With no
 *  `into`, the block's taken out. */
export interface PaneDrop { "block"?: string; "entry"?: string; "into"?: string; "index"?: number }

/** What an item shows: prose; a row — `lead` cells before its label (a picker: ‹ 2/5 ›), its label, `value` the line's
 *  own value, then `cells` (rows on lines next to each other line these up in columns: a turn of a loop each); one
 *  line typed in (submitted to `submit` with the text as its last argument); or a block. */
export type PaneItemContent =
	| { "markdown": string }
	| { "label"?: string; "lead"?: PaneCell[]; "value"?: PaneCell; "cells": PaneCell[] }
	| { "label": string; "input": { "value": string; "placeholder"?: string; "submit": PaneCommand } }
	| { "block": PaneBlock };

/** An item beside the code: `actions` its buttons — under it, or at a row's end, shown as it's hovered or, with a `tone`, always; `tone` how it's
 *  marked. A click on one turns the item's buttons off until it's drawn again; a command that fails says why under it.
 *  A block has `in` instead, the item or group that holds it, in the order they're given: what's done with it is `drop`'s. */
export interface PaneItem { "id": string; "at": PaneAt; "content": PaneItemContent; "in"?: string; "actions"?: PaneAction[]; "tone"?: "info" | "question" | "warning" | "error" }

/** A card drawn around the lines `at` spans, its label (and `detail`) on its border, `title` on hover; `state` how its
 *  code ran, said as `stateText` (else "ran", "partly ran", "didn't run"). */
export interface PaneGroup { "id": string; "at": PaneAt; "label": string; "detail"?: string; "title"?: string; "state"?: "ran" | "partial" | "missed"; "stateText"?: string }

/** A mark in the gutter column left of the code, on `at`'s first line: `title` on hover. */
export interface PaneMark { "at": PaneAt; "kind": "ran" | "partial" | "missed" | "crashed" | "stopped" | "rule" | "rule-uncertain"; "title"?: string }

/** A run kept of the file (a ball on the pane's first line, oldest first): `title` on hover, `state` how it ended (ran to
 *  its end, crashed, stopped short), `picked` the one the view shows, `command` run on a click (picks it). */
export interface PaneRun { "id": string; "title": string; "state"?: "ran" | "crashed" | "stopped"; "picked"?: boolean; "command": PaneCommand }

/** Where a run went, in the order it went (a statement's place each, `at`): the editor rolls a ball down the gutter
 *  along it once for each `id` it's given — a new run, or one picked — then lets it settle. `live`: the run is still
 *  going, and `at` is where it is now — the ball follows it there, and the same `id`'s path without `live` settles it
 *  where it ended rather than rolling it again. */
export interface PanePath { "id": string; "at": PaneAt[]; "live"?: true }

/** What a view shows of a file: its items, cards, gutter marks — and, for a view of runs, the runs kept (`runs`) and the
 *  shown one's `path`. Where its items are blocks, its groups hold them, `library` is what else can be put in, and `drop`
 *  is run with a `PaneDrop` for each one moved, put in or taken out: it changes the code, which is asked about again then,
 *  or fails and says why. Without it nothing can be. */
export interface PaneContent { "library"?: { "id": string; "title": string; "icon"?: string; "tooltip"?: string }[]; "drop"?: PaneCommand; "items": PaneItem[]; "groups"?: PaneGroup[]; "marks"?: PaneMark[]; "runs"?: PaneRun[]; "path"?: PanePath }

/** A view, as a manifest declares it (`contributes.paneViews`). */
export interface PaneViewDeclaration { "id": string; "label"?: string; "title"?: string; "into"?: string }

/** What runs the command: an extension's `vscode.commands`. */
interface Commands { "executeCommand": <T>(command: string, ...rest: unknown[]) => PromiseLike<T> }

/** Tell the editor view `view`'s content changed — `uri`'s (a file URI's string), or every file's. */
export async function refreshPane(commands: Commands, view: string, uri?: string): Promise<void> {
	await Promise.resolve(commands.executeCommand("editor.pane.refresh", view, ...uri === undefined
		? []
		: [uri])).catch(() => undefined);
}
