/**
 * The Traffic page (packages/api/README.md, "The UI"): what the last day would cost against the budget (the cost guard,
 * packages/api/src/spend.ts), then Cloudflare's analytics of the zone and the Workers for a window
 * (packages/api/src/traffic.ts).
 */
import { At, Code, Loading, Table, useRead, ViewSelect } from "./ui";

/** The cost guard's estimate (packages/api/src/spend.ts): overage rates, so an overestimate. */
export interface Spend {
	"budget": number;
	"warnAt": number;
	"last24Hours": { "total": number; "meters": { "meter": string; "amount": number; "dollars": number }[] };
	"days": { "date": string; "dollars": number }[];
}

/** Cloudflare's analytics, as /admin/traffic shapes them (packages/api/src/traffic.ts). */
export interface Traffic {
	"window": { "name": string; "since": string; "until": string };
	"byHost": { "host": string; "status": number; "requests": number }[];
	"paths": { "host": string; "path": string; "status": number; "requests": number }[];
	"agents": { "agent": string; "requests": number }[];
	"countries": { "country": string; "requests": number }[];
	"hours": { "hour": string; "host": string; "requests": number }[];
	"workers": { "script": string; "requests": number; "errors": number; "subrequests": number; "cpuP50": number; "cpuP99": number }[];
}

/** Dollars, to the cent, or closer where they're less than one. */
function Money({ dollars }: { "dollars": number }) {
	return <wa-format-number type="currency" value={dollars} minimum-fraction-digits={dollars < 0.01 && dollars > 0 ? 4 : 2} />;
}

/** The Traffic page's first section: what the last 24 hours would cost, against the budget, and the last 14 days. */
function SpendSection() {
	const read = useRead("/spend");

	return (
		<Loading read={read}>{() => {
			const spend = read.data!;
			const share = Math.min(1, spend.last24Hours.total / spend.budget);

			return (
				<div class="wa-stack">
					<heading-row heading="Spend" level={2}>
						<p>The last 24 hours at Cloudflare's overage rates (what the plan includes isn't taken off, so this is high). At <Money dollars={spend.warnAt} /> you're emailed; at <Money dollars={spend.budget} /> the cost guard turns the kill switch on. Checked hourly.</p>
					</heading-row>
					<div class="wa-cluster wa-gap-s">
						<strong class="wa-heading-2xl"><Money dollars={spend.last24Hours.total} /></strong>
						<span class="wa-color-text-quiet">of <Money dollars={spend.budget} /> a day</span>
					</div>
					<wa-progress-bar value={share * 100} label="Share of the daily budget" />
					<Table label="What the last 24 hours cost" head={["Meter", "Last 24 hours", "Cost"]} numbers={["Last 24 hours", "Cost"]}>
						{spend.last24Hours.meters.map((meter) => (
							<tr key={meter.meter}><td>{meter.meter}</td><td><wa-format-number value={Math.round(meter.amount)} /></td><td><Money dollars={meter.dollars} /></td></tr>
						))}
					</Table>
					<Table label="What each day cost" head={["Day (UTC)", "Estimate"]} numbers={["Estimate"]}>
						{spend.days.toReversed().map((day) => (
							<tr key={day.date}><td>{day.date}</td><td><Money dollars={day.dollars} /></td></tr>
						))}
					</Table>
				</div>
			);
		}}</Loading>
	);
}

/** A status code as a badge: success, redirect, client error, server error. */
function Status({ code }: { "code": number }) {
	return <wa-badge variant={code >= 500 ? "danger" : code >= 400 ? "warning" : code >= 300 ? "neutral" : "success"}>{code}</wa-badge>;
}

const WINDOWS = { "1h": "The last hour", "6h": "The last 6 hours", "24h": "The last 24 hours" };

/** Cloudflare's analytics of the zone (every host, the static ones included) and the Workers, for a window. */
export function TrafficPage({ query }: { "query": URLSearchParams }) {
	const window = query.get("window") ?? "24h";
	const read = useRead(`/traffic?window=${encodeURIComponent(window)}`);

	return (
		<section class="wa-stack wa-gap-l">
			<heading-row heading="Traffic" level={1}>
				<ViewSelect label="Window" value={window} views={WINDOWS} to={(shown) => `#/traffic?window=${shown}`} />
			</heading-row>
			<Loading read={read}>{() => {
				const traffic = read.data!;
				const hosts = [...new Set(traffic.byHost.map((row) => row.host))];
				const total = (host: string): number => traffic.byHost.filter((row) => row.host === host).reduce((sum, row) => sum + row.requests, 0);
				const hours = [...new Set(traffic.hours.map((row) => row.hour))];

				return (
					<div class="wa-stack wa-gap-l">
						<SpendSection />
						<p class="wa-color-text-quiet">Cloudflare's analytics, <At at={traffic.window.since} /> to <At at={traffic.window.until} />. The Free plan has no network (ASN) or security-event breakdowns.</p>
						<heading-row heading="Workers" level={2} />
						<Table label="Workers" head={["Worker", "Requests", "Errors", "Subrequests", "CPU p50", "CPU p99"]} numbers={["Requests", "Errors", "Subrequests", "CPU p50", "CPU p99"]}>
							{traffic.workers.map((row) => (
								<tr key={row.script}><td><Code text={row.script} /></td><td>{row.requests}</td><td>{row.errors}</td><td>{row.subrequests}</td><td>{(row.cpuP50 / 1000).toFixed(1)} ms</td><td>{(row.cpuP99 / 1000).toFixed(1)} ms</td></tr>
							))}
						</Table>
						<heading-row heading="By host and status" level={2} />
						<Table label="Requests by host and status" head={["Host", "Requests", "Statuses"]} numbers={["Requests"]}>
							{hosts.map((host) => (
								<tr key={host}>
									<td><Code text={host} /></td>
									<td>{total(host)}</td>
									<td><div class="wa-cluster wa-gap-2xs">{traffic.byHost.filter((row) => row.host === host).map((row) => <span key={row.status}><Status code={row.status} /> {row.requests}</span>)}</div></td>
								</tr>
							))}
						</Table>
						<heading-row heading="By hour" level={2} />
						<Table label="Requests by hour" head={["Hour", ...hosts]} numbers={hosts}>
							{hours.map((hour) => (
								<tr key={hour}>
									<td><wa-format-date date={hour} month="short" day="numeric" hour="numeric" /></td>
									{hosts.map((host) => <td key={host}>{traffic.hours.find((row) => row.hour === hour && row.host === host)?.requests ?? ""}</td>)}
								</tr>
							))}
						</Table>
						<heading-row heading="Top paths" level={2} />
						<Table label="Top paths" head={["Requests", "Status", "Host", "Path"]} numbers={["Requests"]}>
							{traffic.paths.map((row) => <tr key={`${row.host}${row.path}${row.status}`}><td>{row.requests}</td><td><Status code={row.status} /></td><td><Code text={row.host} /></td><td><Code text={row.path} /></td></tr>)}
						</Table>
						<div class="wa-grid wa-gap-l wa-align-items-start pair">
							<div class="wa-stack">
								<heading-row heading="Top agents" level={2} />
								<Table label="Top agents" head={["Requests", "User agent"]} numbers={["Requests"]}>
									{traffic.agents.map((row) => <tr key={row.agent}><td>{row.requests}</td><td class="agent wa-text-truncate" title={row.agent}>{row.agent === "" ? "(none)" : <Code text={row.agent} />}</td></tr>)}
								</Table>
							</div>
							<div class="wa-stack">
								<heading-row heading="Countries" level={2} />
								<Table label="Countries" head={["Requests", "Country"]} numbers={["Requests"]}>
									{traffic.countries.map((row) => <tr key={row.country}><td>{row.requests}</td><td>{row.country}</td></tr>)}
								</Table>
							</div>
						</div>
					</div>
				);
			}}</Loading>
		</section>
	);
}
