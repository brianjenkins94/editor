/**
 * The kill switch (packages/api/README.md, O1): while it's on, a banner says why, by whom and since
 * when, on every page; the owner (`maintenance:switch`) turns it off there, or on from the Overview, with a reason. The
 * API audits every flip and emails the owner. Beside it, the narrower switches (O8): one part of the API paused, each
 * shown on every page while it is, paused or resumed by the owner from the Overview.
 */
import { useState } from "preact/hooks";
import { submit } from "./session";

export interface Maintenance { "on": boolean; "reason": string | null; "by": string | null; "at": number | null }

/** Turn something on or off, then draw the app again from /me. What went wrong, if it didn't. */
async function turn(path: string, form: Record<string, string>): Promise<string | undefined> {
	try {
		const answer = await submit<unknown>(path, form);

		if (answer.ok) {
			location.reload();

			return undefined;
		}

		return answer.body.reason ?? "That didn't work. Try again.";
	} catch {
		return "Couldn't reach the API.";
	}
}

const flip = async (to: "on" | "off", reason: string) => turn("/maintenance", { "turn": to, "reason": reason });

/** A narrower switch (packages/api src/maintenance.ts, SWITCHES): what it pauses, in words, and whether it is. */
export interface SwitchState { "name": string; "what": string; "detail": string; "paused": { "reason": string | null; "by": string | null; "at": number } | null }

const turnSwitch = async (name: string, to: "pause" | "resume", reason: string) => turn("/switches", { "name": name, "turn": to, "reason": reason });

/** Who flipped it, in words. */
const who = (by: string | null): string => (by === null ? "someone" : by.startsWith("user:") ? "the owner" : by);

export function MaintenanceBanner({ maintenance, canSwitch }: { "maintenance": Maintenance; "canSwitch": boolean }) {
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState<string | undefined>();

	if (!maintenance.on) {
		return null;
	}

	return (
		<div class="wa-stack wa-gap-xs">
			<action-callout
				variant="danger"
				label={`The API is down for maintenance. ${maintenance.reason ?? "No reason given"}; turned on by ${who(maintenance.by)}${maintenance.at === null ? "" : `, ${new Date(maintenance.at).toLocaleString()}`}. Everyone but you gets "Down for maintenance".`}
				choices={canSwitch ? [{ "value": "off", "label": "Turn it off" }] : []}
				choice={busy ? "off" : undefined}
				onchoose={() => {
					setBusy(true);
					void flip("off", "").then((failed) => {
						setBusy(false);
						setProblem(failed);
					});
				}}
			/>
			<status-line text={problem} variant="danger" />
		</div>
	);
}

/** On the Overview, for the owner: turning it on, with a reason, after a second look. */
export function KillSwitch({ maintenance }: { "maintenance": Maintenance }) {
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState<string | undefined>();

	if (maintenance.on) {
		return null;
	}

	return (
		<wa-card>
			<div class="wa-stack">
				<heading-row heading="Kill switch" level={3}>
					<p>Takes the API down for everyone but you: the editor carries on signed out, the sites stay up. Every flip is audited and emailed to you.</p>
				</heading-row>
				<confirm-inline
					label="Turn on…"
					message="Everyone but you gets “Down for maintenance” until you turn it off."
					reason="Why"
					action="Take the API down"
					busy={busy}
					problem={problem}
					onconfirm={({ detail }: CustomEvent<string>) => {
						setBusy(true);
						void flip("on", detail).then((failed) => {
							setBusy(false);
							setProblem(failed);
						});
					}}
				/>
			</div>
		</wa-card>
	);
}

/** On every page: each paused switch, why, by whom and since when; the owner resumes it there. */
export function PausedBanner({ switches, canSwitch }: { "switches": SwitchState[]; "canSwitch": boolean }) {
	const [busy, setBusy] = useState<string | undefined>();
	const [problem, setProblem] = useState<string | undefined>();

	return (
		<>
			{switches.filter((each) => each.paused !== null).map((each) => (
				<action-callout
					key={each.name}
					variant="warning"
					label={`Paused: ${each.what}. ${each.paused?.reason ?? "No reason given"}; by ${who(each.paused?.by ?? null)}, ${new Date(each.paused?.at ?? 0).toLocaleString()}. ${each.detail}`}
					choices={canSwitch ? [{ "value": "resume", "label": "Resume" }] : []}
					choice={busy === each.name ? "resume" : undefined}
					onchoose={() => {
						setBusy(each.name);
						void turnSwitch(each.name, "resume", "").then((failed) => {
							setBusy(undefined);
							setProblem(failed);
						});
					}}
				/>
			))}
			<status-line text={problem} variant="danger" />
		</>
	);
}

/** One switch on the Overview: what it pauses, and pausing it with a reason after a second look. */
function SwitchRow({ state }: { "state": SwitchState }) {
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState<string | undefined>();

	return (
		<div class="wa-stack wa-gap-xs">
			<heading-row heading={state.what}>
				<span>{state.detail}</span>
				{state.paused !== null && <wa-badge slot="actions" variant="warning">paused</wa-badge>}
			</heading-row>
			{state.paused === null && (
				<confirm-inline
					label="Pause…"
					variant="warning"
					message={state.detail}
					reason="Why"
					action="Pause it"
					busy={busy}
					problem={problem}
					onconfirm={({ detail }: CustomEvent<string>) => {
						setBusy(true);
						void turnSwitch(state.name, "pause", detail).then((failed) => {
							setBusy(false);
							setProblem(failed);
						});
					}}
				/>
			)}
		</div>
	);
}

/** On the Overview, for the owner: the narrower switches, each paused or resumed on its own. A paused one is resumed
 *  from its banner. */
export function Switches({ switches }: { "switches": SwitchState[] }) {
	return (
		<wa-card>
			<div class="wa-stack">
				<heading-row heading="Switches" level={3}>
					<p>One part of the API paused, not all of it: the rest carries on. Every flip is audited and emailed to you.</p>
				</heading-row>
				{switches.map((state, index) => (
					<div key={state.name} class="wa-stack">
						{index > 0 && <wa-divider />}
						<SwitchRow state={state} />
					</div>
				))}
			</div>
		</wa-card>
	);
}
