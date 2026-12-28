/**
 * The admin app's overview and its users (packages/api/README.md, "The UI"): a page of cards, the list of accounts, and
 * one user's identities, sign-ins and audit rows. Each reads the admin API; what the signed-in user's roles don't allow,
 * the API refuses and the page says so.
 */
import type { ComponentChildren } from "preact";
import { AuditRows, ROUTINE } from "./audit";
import { SessionRows } from "./sessions";
import { Code, Day, Loading, Login, short, Table, useLogin, useRead, When } from "./ui";

export interface User { "id": string; "githubId": number | null; "createdAt": number; "deletedAt": number | null; "liveSessions": number; "lastSeenAt": number | null }

/** A deleted account is kept 30 days (packages/api/src/account.ts, GRACE_DAYS), restorable by signing in, then purged. */
const PURGE_AFTER = 30 * 86_400_000;

function Deleted({ at }: { "at": number | null }) {
	return at === null ? null : <wa-badge variant="danger" title={`Purged after ${new Date(at + PURGE_AFTER).toLocaleDateString()} unless they sign in again`}>deleted</wa-badge>;
}

export function Overview({ "switch": killSwitch }: { "switch"?: ComponentChildren }) {
	const users = useRead("/users");
	const sessions = useRead("/sessions");
	const today = useRead("/audit?since=24h&limit=500");
	const suspicious = today.data?.rows.filter((row) => !ROUTINE.has(row.event));

	return (
		<section class="wa-stack wa-gap-l">
			<heading-row heading="Overview" level={1} />
			<div class="wa-grid wa-gap-l stats">
				<stat-card label="Users" value={users.data?.users.length} href="#/users" />
				<stat-card label="Live sign-ins" value={sessions.data?.sessions.length} href="#/sessions" />
				<stat-card label="Audit rows, last 24 hours" value={today.data?.rows.length} href="#/audit?since=24h" />
				<stat-card label="Worth a look, last 24 hours" value={suspicious?.length} href="#/audit?since=24h&suspicious=true" />
			</div>
			{killSwitch}
		</section>
	);
}

export function Users() {
	const read = useRead("/users");

	return (
		<section class="wa-stack wa-gap-l">
			<heading-row heading="Users" level={1} />
			<Table label="Users" head={["GitHub", "Joined", "Live sign-ins", "Last seen", "Our id"]} numbers={["Live sign-ins"]} busy={read.data === undefined} problem={read.error}>
				{read.data?.users.map((user) => (
					<tr key={user.id}>
						<td><a href={`#/users/${user.id}`}><Login id={user.githubId} /></a> <Deleted at={user.deletedAt} /></td>
						<td><When at={user.createdAt} /></td>
						<td>{user.liveSessions}</td>
						<td><When at={user.lastSeenAt} /></td>
						<td><Code text={short(user.id)} /></td>
					</tr>
				))}
			</Table>
		</section>
	);
}

/** Who they are, in their page's heading. */
function UserHeading({ id, user }: { "id": string; "user": Pick<User, "githubId" | "createdAt" | "deletedAt"> }) {
	return (
		<heading-row heading={useLogin(user.githubId)} level={1}>
			{user.deletedAt !== null && <span slot="actions"><Deleted at={user.deletedAt} /></span>}
			<p>{user.githubId === null ? "No GitHub account" : `GitHub user ${user.githubId}`} · joined <When at={user.createdAt} /> · our id <Code text={id} /></p>
		</heading-row>
	);
}

export function UserPage({ id }: { "id": string }) {
	const read = useRead(`/users/${encodeURIComponent(id)}`);

	return (
		<Loading read={read}>{() => (
			<section class="wa-stack wa-gap-l">
				<UserHeading id={id} user={read.data!.user} />
				{read.data!.user.deletedAt !== null && <wa-callout variant="warning">They deleted their account <When at={read.data!.user.deletedAt} />. It's purged after <Day at={read.data!.user.deletedAt + PURGE_AFTER} />, unless they sign in again before then.</wa-callout>}
				<heading-row heading="Sign-ins" level={2} />
				<SessionRows sessions={read.data!.sessions} withUser={false} />
				<heading-row heading="Latest audit rows" level={2} />
				<AuditRows rows={read.data!.audit} />
			</section>
		)}</Loading>
	);
}
