/**
 * The Mail page (packages/api/README.md, "The Mail page"): what our email did, from GET /admin/mail. Ours (the audit log: codes sent, sign-ins by
 * email, refusals on the way) beside Cloudflare's (Email Service's analytics: delivered or not, and SPF, DKIM and DMARC).
 * Counts by day and reason; never a user's address. And the smoke test (its last runs, and a run now), our own inbox
 * (GET /admin/inbox: mail to our own addresses, who from and its subject), and the alerts emailed to the owner (GET
 * /admin/alerts: each, and whether Cloudflare delivered it; and a test alert).
 */
import { useContext, useState } from "preact/hooks";
import { post } from "./session";
import { At, Code, Loading, Permissions, Table, useRead, ViewSelect } from "./ui";

export interface Mail {
	"window": { "days": number; "since": string; "until": string };
	"days": { "day": string; "sent": number; "delivered": number; "failed": number; "signedIn": number; "refused": number }[];
	"refusals": { "reason": string; "count": number }[];
	"failures": { "reason": string; "count": number }[];
	"authentication": { "check": string; "results": { "result": string; "count": number }[] }[];
	"smoke": { "at": number; "passed": boolean; "reason": string }[];
	"cloudflare": { "ok": true } | { "error": string };
}

export interface Alerts {
	"configured": boolean;
	"delivery": string | null;
	"alerts": { "id": number; "at": number; "subject": string; "text": string; "status": string; "detail": string | null }[];
}

/** How an alert's fate reads. */
const variantOf = (status: string): string => (status === "delivered" ? "success" : status === "sent" ? "neutral" : "danger");

/** The emails to the owner (the kill switch, the cost guard, the tripwire, errors): each, what it said, and what
 *  Cloudflare says became of it; and a test alert, to check they arrive without anyone asking. */
function AlertsSection() {
	const canSend = useContext(Permissions).includes("mail:test");
	const [sending, setSending] = useState(false);
	const [reads, setReads] = useState(0);
	const [open, setOpen] = useState<number | undefined>();
	const read = useRead("/alerts", { "again": reads });
	const alerts = read.data;

	return (
		<div class="wa-stack">
			<heading-row heading="Alerts to you" level={2}>
				{canSend && (
					<wa-button
						slot="actions"
						size="s"
						loading={sending}
						onClick={() => {
							setSending(true);
							post("/alerts/test", {}).finally(() => {
								setSending(false);
								setReads(reads + 1);
								// Cloudflare's delivery record lags a minute or so: look again then.
								setTimeout(() => {
									setReads((count) => count + 1);
								}, 90_000);
							});
						}}
					>
						Send a test alert
					</wa-button>
				)}
				<p class="wa-color-text-quiet">Every email to ALERT_EMAIL: the kill switch flipping, spend past its budget, the tripwire, errors. "Sent" means Email Service took it and Cloudflare hasn't reported on it yet (a minute or two).</p>
			</heading-row>
			{alerts !== undefined && !alerts.configured && <wa-callout variant="danger">ALERT_EMAIL isn't set in this environment: alerts are logged here but not sent.</wa-callout>}
			{alerts?.delivery !== null && alerts?.delivery !== undefined && <wa-callout variant="neutral">{alerts.delivery}</wa-callout>}
			<Table label="Alerts" empty="None yet." busy={alerts === undefined} problem={read.error} head={["When", "Alert", "Delivery"]}>
					{alerts?.alerts.map((alert) => (
						<tr key={alert.id}>
							<td><At at={alert.at} /></td>
							<td>
								<a
									href="#/mail"
									onClick={(event) => {
										event.preventDefault();
										setOpen(open === alert.id ? undefined : alert.id);
									}}
								>
									{alert.subject}
								</a>
								{open === alert.id && <div class="wa-stack wa-gap-3xs wa-caption-m">{alert.text.split("\n").map((line, index) => <span key={index}>{line}</span>)}</div>}
							</td>
							<td><wa-badge variant={variantOf(alert.status)}>{alert.status}</wa-badge>{alert.detail === null ? "" : ` ${alert.detail}`}</td>
						</tr>
					))}
			</Table>
		</div>
	);
}

export interface Inbox { "addresses": string[]; "mail": { "id": number; "at": number; "address": string; "sender": string; "subject": string; "size": number }[] }

/** The smoke test's last runs, and a run now (it sends a real email: `mail:test`). */
function Smoke({ runs, onRan }: { "runs": Mail["smoke"]; "onRan": () => void }) {
	const canRun = useContext(Permissions).includes("mail:test");
	const [running, setRunning] = useState(false);
	const [result, setResult] = useState<string | undefined>();

	return (
		<div class="wa-stack">
			<heading-row heading="Smoke test" level={2}>
				{canRun && (
					<wa-button
						slot="actions"
						size="s"
						loading={running}
						onClick={() => {
							setRunning(true);
							setResult(undefined);
							post<{ "ok": boolean; "seconds"?: number; "step"?: string; "reason"?: string }>("/mail/smoke", {}).then((answer) => {
								setResult(answer.ok ? `Passed: the email came back in ${answer.seconds} s.` : `Failed at ${answer.step}: ${answer.reason}`);
							}, () => {
								setResult("Couldn't run it.");
							}).finally(() => {
								setRunning(false);
								onRan();
							});
						}}
					>
						Run now
					</wa-button>
				)}
				<p class="wa-color-text-quiet">Daily, and on demand: a sign-in by email with our own address, the code sent through Email Service and read back from our inbox through Email Routing, then the sign-in ended.</p>
			</heading-row>
			<status-line text={result} variant={result?.startsWith("Passed") === true ? "success" : "danger"} />
			<Table label="Smoke test runs" empty="No runs yet." head={["When", "Result", "Detail"]}>
					{runs.map((run) => (
						<tr key={run.at}>
							<td><At at={run.at} /></td>
							<td><wa-badge variant={run.passed ? "success" : "danger"}>{run.passed ? "passed" : "failed"}</wa-badge></td>
							<td>{run.reason}</td>
						</tr>
					))}
			</Table>
		</div>
	);
}

/** Our own inbox: mail to our own addresses, kept a day. */
function InboxSection({ again }: { "again": number }) {
	const { "data": inbox, error } = useRead("/inbox", { "again": again });

	return (
		<div class="wa-stack">
			<heading-row heading="Inbox" level={2}>
				<p>Mail to our own addresses ({inbox?.addresses.join(", ") ?? "…"}), routed here by Email Routing: who from, its subject and size, kept a day. Never its body.</p>
			</heading-row>
			<Table label="Inbox" empty="Nothing in the last day." busy={inbox === undefined} problem={error} head={["When", "To", "From", "Subject", "Size"]} numbers={["Size"]}>
					{inbox?.mail.map((mail) => (
						<tr key={mail.id}>
							<td><At at={mail.at} /></td>
							<td><Code text={mail.address} /></td>
							<td><Code text={mail.sender} /></td>
							<td>{mail.subject}</td>
							<td>{`${Math.ceil(mail.size / 1024)} KB`}</td>
						</tr>
					))}
			</Table>
		</div>
	);
}

const WINDOWS = { "7": "Last 7 days", "14": "Last 14 days", "30": "Last 30 days" };

export function MailPage({ query }: { "query": URLSearchParams }) {
	const days = query.get("days") ?? "14";
	const [reads, setReads] = useState(0);
	const read = useRead(`/mail?days=${encodeURIComponent(days)}`, { "again": reads });
	const mail = read.data;

	if (mail === undefined) {
		return <Loading read={read}>{() => null}</Loading>;
	}

	const total = (key: "sent" | "delivered" | "failed" | "signedIn"): number => mail.days.reduce((sum, day) => sum + day[key], 0);
	const cloudflare = "error" in mail.cloudflare ? undefined : true;

	return (
		<section class="wa-stack wa-gap-l">
			<heading-row heading="Mail" level={1}>
				<ViewSelect label="Window" value={days} views={WINDOWS} to={(shown) => `#/mail?days=${shown}`} />
				<p>Sign-in codes we sent and what came of them: our audit log beside Cloudflare's delivery records. Counts only; never an address.</p>
			</heading-row>
			{"error" in mail.cloudflare && <wa-callout variant="neutral">Cloudflare's delivery records aren't here: {mail.cloudflare.error}</wa-callout>}
			<div class="wa-grid wa-gap-l stats">
				<stat-card label="Codes sent" value={total("sent")} />
				<stat-card label="Delivered" value={cloudflare === undefined ? "—" : total("delivered")} />
				<stat-card label="Not delivered" value={cloudflare === undefined ? "—" : total("failed")} />
				<stat-card label="Signed in by email" value={total("signedIn")} />
			</div>
			<heading-row heading="By day" level={2} />
			<Table label="By day" head={["Day", "Sent", "Delivered", "Not delivered", "Signed in", "Refused"]} numbers={["Sent", "Delivered", "Not delivered", "Signed in", "Refused"]}>
				{mail.days.toReversed().map((day) => (
					<tr key={day.day}>
						<td>{day.day}</td>
						<td>{day.sent}</td>
						<td>{cloudflare === undefined ? "—" : day.delivered}</td>
						<td>{cloudflare === undefined ? "—" : day.failed}</td>
						<td>{day.signedIn}</td>
						<td>{day.refused}</td>
					</tr>
				))}
			</Table>
			<div class="wa-grid wa-gap-l wa-align-items-start pair">
				<div class="wa-stack">
					<heading-row heading="Refused, by reason" level={2} />
					<Table label="Refused, by reason" head={["Reason", "Times"]} numbers={["Times"]}>
							{mail.refusals.map((row) => <tr key={row.reason}><td>{row.reason}</td><td>{row.count}</td></tr>)}
					</Table>
				</div>
				<div class="wa-stack">
					<heading-row heading="Not delivered, by reason" level={2} />
					<Table label="Not delivered, by reason" head={["Status and cause", "Emails"]} numbers={["Emails"]}>
							{mail.failures.map((row) => <tr key={row.reason}><td>{row.reason}</td><td>{row.count}</td></tr>)}
					</Table>
				</div>
			</div>
			<Smoke
				runs={mail.smoke}
				onRan={() => {
					setReads(reads + 1);
				}}
			/>
			<AlertsSection />
			<InboxSection again={reads} />
			{cloudflare !== undefined && (
				<div class="wa-stack">
					<heading-row heading="Authentication" level={2} />
					<Table label="Authentication" head={["Check", "Results"]}>
						{mail.authentication.map((check) => (
							<tr key={check.check}>
								<td>{check.check.toUpperCase()}</td>
								<td><div class="wa-cluster wa-gap-2xs">{check.results.length === 0 ? <span class="wa-color-text-quiet">nothing sent yet</span> : check.results.map((result) => <wa-badge key={result.result} variant={result.result === "pass" ? "success" : "warning"}>{result.result} {result.count}</wa-badge>)}</div></td>
							</tr>
						))}
					</Table>
				</div>
			)}
		</section>
	);
}
