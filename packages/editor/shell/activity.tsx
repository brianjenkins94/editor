/** @jsxImportSource preact */
import type { ActivityRow } from "@brianjenkins94/activity-row";
import type { IconButton } from "@brianjenkins94/icon-button";
import type { Doing } from "../shared/doing";
import type { StepSaid } from "../shared/startup";
import type { ShellContext, ShellFeature } from "./feature";
import { activityRow } from "@brianjenkins94/activity-row";
import { iconButton } from "@brianjenkins94/icon-button";
import { useEffect, useRef, useState } from "preact/hooks";
import { DOING, DOING_OPEN, DOING_STOP } from "../shared/doing";
import { doingOf, STARTUP, startup, stepped } from "../shared/startup";
import "@brianjenkins94/activity-line";
import "@brianjenkins94/toolbar-popover";

// (what waits on the person first, then what's going, what's in line, and what's over)
const ORDER: Doing["state"][] = [
	"yours",
	"running",
	"loading",
	"waiting"
];

function rankOf({ state, serves }: Doing): number {
	return serves === true && state === "running"
		? ORDER.length
		: ORDER.includes(state)
			? ORDER.indexOf(state)
			: ORDER.length + 1;
}

const ENDED: Partial<Record<Doing["state"], { "icon": string; "variant": string }>> = {
	"exited": { "icon": "circle-check", "variant": "success" },
	"failed": { "icon": "circle-x", "variant": "danger" },
	"stopped": { "icon": "circle", "variant": "neutral" }
};

function farOf({ done, of }: Doing): string {
	return of === undefined
		? ""
		: `${String(done)} of ${String(of)}`;
}

// What the line says of everything under way: what's going first, how far it is, and how many more there are; or, with
// nothing going, how the last one went. A server isn't what's going on: it's only running.
function lineOf(starting: Doing[], others: Doing[]) {
	// (its steps are one thing under way, the one it's at)
	const doing = [
		...starting.filter(({ state }) => state !== "waiting" && (state !== "exited" || starting.length === 1)),
		...others
	];
	const yours = doing.filter(({ state }) => state === "yours").length;
	const [first, ...more] = doing.filter((each) => each.serves !== true && ORDER.indexOf(each.state) > 0).toSorted((one, other) => rankOf(one) - rankOf(other));
	const wanted = yours === 0
		? {}
		: { "wanted": `${String(yours)} for you` };

	if (first === undefined) {
		const last = doing.filter(({ endedAt }) => endedAt !== undefined).toSorted((one, other) => other.endedAt - one.endedAt)[0];

		return {
			"text": last?.title ?? "Nothing going",
			"icon": ENDED[last?.state]?.icon,
			"note": last?.says,
			...wanted
		};
	}

	return {
		"text": first.title,
		"busy": true,
		"progress": first.of === undefined
			? undefined
			: Math.round(100 * first.done / first.of),
		"note": [
			first.state === "waiting"
				? first.says
				: farOf(first),
			...more.length === 0
				? []
				: [`${String(more.length)} more`]
		].filter((each) => (each ?? "") !== "").join(", "),
		...wanted
	};
}

function set(row: ActivityRow, attributes: Record<string, string | undefined>): void {
	for (const [name, value] of Object.entries(attributes)) {
		if (value === undefined) {
			row.removeAttribute(name);
		} else if (row.getAttribute(name) !== value) {
			row.setAttribute(name, value);
		}
	}
}

// Each thing's row, kept as it changes, so one that's open stays so.
function drawInto(list: HTMLElement, rows: Map<string, { "row": ActivityRow; "act": IconButton; "body": HTMLElement; "each": Doing }>, starting: Doing[], doing: Doing[], shell: ShellContext): void {
	// (its steps in the order they're gone through; one that's started is only one more thing that's over)
	const ordered = starting.length > 1
		? [
				...starting,
				...doing.toSorted((one, other) => rankOf(one) - rankOf(other))
			]
		: [
				...doing,
				...starting
			].toSorted((one, other) => rankOf(one) - rankOf(other));

	for (const [id, { row }] of rows) {
		if (!ordered.some((each) => each.id === id)) {
			row.remove();
			rows.delete(id);
		}
	}

	for (const [at, each] of ordered.entries()) {
		const { id, title, state, says, stops, opens } = each;

		if (!rows.has(id)) {
			const act = iconButton({});
			const body = document.createElement("div");

			act.addEventListener("click", () => {
				const now = rows.get(id).each;

				if (now.opens === undefined) {
					void shell.rpc.request(DOING_STOP, id).catch(() => undefined);
				} else {
					shell.hub.publish(DOING_OPEN, now.opens);
				}
			});

			rows.set(id, {
				"row": activityRow({
					"label": title,
					"end": [act],
					"children": [body]
				}),
				"act": act,
				"body": body,
				"each": each
			});
		}

		const { row, act, body } = rows.get(id);

		rows.get(id).each = each;
		act.hidden = stops !== true && opens === undefined;
		act.setAttribute("icon", opens === undefined
			? "x"
			: "chevron-right");
		act.setAttribute("label", opens === undefined
			? "Stop"
			: "Show it");

		set(row, {
			"label": title,
			"summary": state === "running"
				? farOf(each)
				: "",
			"status": state === "yours"
				? "for you"
				: state === "exited"
					? "done"
					: state,
			"variant": state === "yours"
				? "warning"
				: ENDED[state]?.variant,
			"busy": state === "running" || state === "loading"
				? ""
				: undefined
		});
		body.textContent = [title, says].filter((part) => part !== undefined).join(": ");

		if (list.children[at] !== row) {
			list.insertBefore(row, list.children[at] ?? null);
		}
	}
}

function Activity({ shell }: { "shell": ShellContext }) {
	const [doing, setDoing] = useState<Doing[]>([]);
	const [starts, setStarts] = useState(() => startup(performance.timeOrigin));
	const starting = doingOf(starts);
	const list = useRef<HTMLDivElement>(null);
	const rows = useRef(new Map());

	useEffect(() => shell.hub.subscribe(DOING, (now) => { setDoing(now as Doing[]); }), [shell]);
	useEffect(() => shell.hub.subscribe(STARTUP, (said) => { setStarts((before) => stepped(before, said as StepSaid, Date.now())); }), [shell]);
	useEffect(() => { drawInto(list.current, rows.current, starting, doing, shell); }, [starts, doing]);

	return (
		<toolbar-popover heading="Activity" placement="bottom" wide>
			<activity-line slot="trigger" {...lineOf(starting, doing)} />

			<div ref={list} class="wa-stack wa-gap-2xs" />
		</toolbar-popover>
	);
}

// What the editor has under way, in the middle of the bar above it (F-228).
export const activity: ShellFeature = {
	"control": { "place": "middle", "Control": Activity }
};
