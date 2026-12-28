/**
 * What the admin app's pages share (packages/api/README.md, "The UI"): the signed-in admin's permissions, a read of the
 * admin API and what it answers, and the pieces every page draws its tables with. Each page is its feature's own file
 * (users.tsx, sessions.tsx, audit.tsx, unusual.tsx, traffic.tsx; errors, mail, the timeline and the switches beside them).
 */
import type { ComponentChildren } from "preact";
import type { AuditRow } from "./audit";
import type { Spend, Traffic } from "./traffic";
import type { Unusual } from "./unusual";
import type { User } from "./users";
import type { ErrorGroup, ErrorOccurrence, ErrorsSeen } from "./errors";
import type { Alerts, Inbox, Mail } from "./mail";
import type { Item } from "./queue";
import type { Timeline } from "./timeline";
import { createContext } from "preact";
import { useEffect, useState } from "preact/hooks";
import { loginOf } from "./logins";
import { get } from "./session";

/** The signed-in admin's permissions (GET /admin/me), for the pages to offer only what they may do. */
export const Permissions = createContext<string[]>([]);

/** A sign-in as the admin API answers it (packages/api/src/admin.ts). */
export interface Session { "id": string; "client": string; "label": string | null; "createdAt": number; "lastUsedAt": number; "revokedAt": number | null; "current": boolean; "userId"?: string; "githubId"?: number | null }

/** What each admin API read answers, by path: the type of a page's data follows from the path it reads. */
export interface Reads {
	"/users": { "users": User[] };
	"/sessions": { "sessions": Session[] };
	"/unusual": { "sessions": Unusual[] };
	[user: `/users/${string}`]: { "user": { "githubId": number | null; "createdAt": number; "deletedAt": number | null }; "sessions": Session[]; "audit": AuditRow[] };
	[audit: `/audit?${string}`]: { "rows": AuditRow[] };
	[traffic: `/traffic?${string}`]: Traffic;
	"/spend": Spend;
	"/queue": { "items": Item[] };
	"/queue?closed=1": { "items": Item[] };
	[errors: `/errors?${string}`]: ErrorsSeen;
	[timeline: `/sessions/${string}/timeline`]: Timeline;
	[group: `/errors/${string}`]: ErrorGroup & ErrorOccurrence;
	[mail: `/mail?${string}`]: Mail;
	"/inbox": Inbox;
	"/alerts": Alerts;
}

const REFUSALS: Record<string, string> = {
	"403": "Your roles don't include this.",
	"503": "No analytics token is set for this API (ANALYTICS_TOKEN)."
};

/** A read, its result once it's here, and what went wrong if it didn't come: `missing`, where the API has no such thing.
 *  Read `again` as that changes, what's here staying until the next is. */
export function useRead<P extends keyof Reads>(path: P, { again = 0, missing = "Couldn't load this." }: { "again"?: number; "missing"?: string } = {}): { "data"?: Reads[P]; "error"?: string } {
	const [result, setResult] = useState<{ "path": P; "data"?: Reads[P]; "error"?: string }>({ "path": path });

	useEffect(() => {
		let current = true;

		get<Reads[P]>(path).then((data) => {
			if (current) {
				setResult({ "path": path, "data": data });
			}
		}, (error: unknown) => {
			const status = error instanceof Error ? / (\d{3})$/u.exec(error.message)?.[1] ?? "" : "";

			if (current) {
				setResult({ "path": path, "error": status === "404" ? missing : REFUSALS[status] ?? "Couldn't load this." });
			}
		});

		return () => {
			current = false;
		};
	}, [path, again]);

	return result.path === path ? result : {};
}

export function Loading({ read, children }: { "read": { "data"?: unknown; "error"?: string }; "children": () => ComponentChildren }) {
	return <async-view busy={read.data === undefined && read.error === undefined} problem={read.error}>{read.data !== undefined && children()}</async-view>;
}

/** What a GitHub user is called: their login, or their id until it's looked up. */
export function useLogin(id: number | null): string {
	const [login, setLogin] = useState<string | undefined>();

	useEffect(() => {
		if (id !== null) {
			void loginOf(id).then(setLogin);
		}
	}, [id]);

	return id === null ? "by email" : login ?? `#${id}`;
}

/** A GitHub user, by login (looked up live) with their id; a user with no GitHub account signs in by email (C2), and
 *  the admin app doesn't show their address. */
export function Login({ id }: { "id": number | null }) {
	const login = useLogin(id);

	return id === null ? <span class="wa-color-text-quiet" title="No GitHub account: signs in by email">{login}</span> : <span title={`GitHub user ${id}`}>{login}</span>;
}

/** A moment, relative ("3 minutes ago"), with the exact time on hover. */
export function When({ at }: { "at": number | null }) {
	return at === null ? <span class="wa-color-text-quiet">never</span> : <wa-relative-time date={new Date(at).toISOString()} title={new Date(at).toLocaleString()} />;
}

/** A moment in full, to the second. */
export function At({ at }: { "at": number | string }) {
	return <wa-format-date date={new Date(at).toISOString()} year="numeric" month="numeric" day="numeric" hour="numeric" minute="2-digit" second="2-digit" />;
}

/** The day a moment is in. */
export function Day({ at }: { "at": number }) {
	return <wa-format-date date={new Date(at).toISOString()} />;
}

/** An id, or anything else a machine said; nothing, if it said nothing. */
export function Code({ text, title }: { "text": string | null | undefined; "title"?: string }) {
	return text === null || text === undefined || text === "" ? null : <code title={title}>{text}</code>;
}

/** The pages above this one, by their address, then this one. */
export function Trail({ above, here }: { "above": Record<string, string>; "here"?: string }) {
	return (
		<wa-breadcrumb label="The pages above this one">
			{Object.entries(above).map(([href, name]) => <wa-breadcrumb-item key={href} href={href}>{name}</wa-breadcrumb-item>)}
			{here !== undefined && <wa-breadcrumb-item>{here}</wa-breadcrumb-item>}
		</wa-breadcrumb>
	);
}

export const short = (id: string | null | undefined): string => (typeof id === "string" ? `${id.slice(0, 8)}…` : "");

/** What a table says in its rows' place: that there are none, and more about it, where that's all its page has; that they're
 *  on their way; or what went wrong. */
export interface Instead { "empty"?: string; "about"?: string; "icon"?: string; "busy"?: boolean; "problem"?: string }

/** A table of what `label` says, under its headings: those in `numbers` are over numbers, which end together. */
export function Table({ label, head, numbers = [], empty = "None.", children, ...instead }: Instead & { "label": string; "head": string[]; "numbers"?: string[]; "children": ComponentChildren }) {
	return (
		<data-table label={label} empty={empty} {...instead}>
			<table>
				<thead><tr>{head.map((name) => <th key={name} data-number={numbers.includes(name) ? "" : undefined}>{name}</th>)}</tr></thead>
				<tbody>{children}</tbody>
			</table>
		</data-table>
	);
}

/** Which of a page's views is shown, in its heading: the address says, so each has a link of its own (`to`). */
export function ViewSelect({ label, value, views, to }: { "label": string; "value": string; "views": Record<string, string>; "to": (value: string) => string }) {
	return (
		<wa-select slot="actions" value={value} aria-label={label} onChange={(event: Event) => { location.hash = to((event.target as HTMLSelectElement).value); }}>
			{Object.entries(views).map(([each, says]) => <wa-option key={each} value={each}>{says}</wa-option>)}
		</wa-select>
	);
}
