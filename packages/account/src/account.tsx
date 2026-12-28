/** @jsxImportSource preact */
/**
 * Your account (packages/api/README.md, *Sign-in methods*, C3–C7): how you sign in (GitHub, your email, a password), setting or
 * changing your password (a code to your email first, the action's own check), and two-factor. The same for the editor
 * and the admin app: each passes how it reaches the API's account routes (`AccountApi`), registers the Web Awesome
 * components used here (button, callout, copy-button, format-date, input) and calls `accountStyles()` (theme/styles/account) once. It's
 * linked (`file:`), not published; each app's build dedupes Preact so there's one copy.
 */
import type { ComponentChildren } from "preact";
import { createContext } from "preact";
import { useContext, useEffect, useState } from "preact/hooks";
import "@brianjenkins94/action-callout";
import "@brianjenkins94/async-view";
import "@brianjenkins94/data-table";
import "@brianjenkins94/heading-row";
import "@brianjenkins94/inline-form";
import "@brianjenkins94/status-line";

/** How the app reaches its account routes (`/account…`: the admin app's under /admin, the editor's at the API's root). */
export interface AccountApi {
	"get": <T>(path: string) => Promise<T>;
	"submit": <T>(path: string, form: Record<string, string>) => Promise<{ "ok": boolean; "status": number; "body": Partial<T> & { "reason"?: string } }>;
	/** A GitHub id's login, for showing; none says the id. */
	"loginOf"?: (githubId: number) => Promise<string | undefined>;
}

const Api = createContext<AccountApi | undefined>(undefined);

export interface Account { "user": string; "githubId": number | null; "email": { "address": string; "verifiedAt": number | null } | null; "password": { "setAt": number } | null; "mfa": { "enrolledAt": number; "recoveryLeft": number } | null; "emailMfa": { "enrolledAt": number } | null; "passkeys": { "id": string; "createdAt": number; "lastUsedAt": number | null; "synced": boolean }[] }

/** What a refusal's reason means, in words (packages/api/src/password.ts and email.ts say it plainly already; these few
 *  read better for a person). */
const WORDS: Record<string, string> = {
	"password: code wrong": "That isn't the code we sent.",
	"code wrong": "That isn't the code we sent.",
	"code expired": "That code has expired. Ask for another.",
	"too many tries": "Too many tries. Wait a minute, then try again.",
	"a code was sent less than a minute ago": "A code was sent less than a minute ago. Wait a moment, then ask again."
};

/** A refusal's reason, in words. */
const said = (reason = ""): string => WORDS[reason] ?? (reason === "" ? "That didn't work. Try again." : `${reason[0]?.toUpperCase() ?? ""}${reason.slice(1)}.`);

/** A form POST: its body, or what's wrong with it, in words. */
async function postWithReason<T>(submit: AccountApi["submit"], path: string, form: Record<string, string>): Promise<{ "ok": true; "body": Partial<T> } | { "ok": false; "reason": string }> {
	try {
		const answer = await submit<T>(path, form);

		return answer.ok ? { "ok": true, "body": answer.body } : { "ok": false, "reason": said(answer.body.reason) };
	} catch {
		return { "ok": false, "reason": "Couldn't reach the API." };
	}
}

/** A way in that's another account's (the API's 409): whose, and whether it holds nothing else, so it can be merged in. */
interface Taken { "account": string; "mergeable": boolean }

/** A link's answer: done, another account's (Taken), or what's wrong in words. */
async function linkWith(submit: AccountApi["submit"], path: string, form: Record<string, string>): Promise<{ "ok": true } | { "taken": Taken } | { "reason": string }> {
	try {
		const answer = await submit<Taken>(path, form);

		if (answer.ok) {
			return { "ok": true };
		}

		return answer.status === 409 && typeof answer.body.account === "string" ? { "taken": { "account": answer.body.account, "mergeable": answer.body.mergeable === true } } : { "reason": said(answer.body.reason) };
	} catch {
		return { "reason": "Couldn't reach the API." };
	}
}

/** What each part of the page asks the API with: whether it's waiting on an answer, and what was wrong with the last. Each
 *  answers with nothing where it was refused, which `problem` then says. */
function useAsking() {
	const { submit } = useContext(Api) as AccountApi;
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState<string | undefined>();
	const during = async <A extends object>(answering: Promise<A | { "reason": string }>): Promise<A | undefined> => {
		setBusy(true);
		setProblem(undefined);

		const answer = await answering;

		setBusy(false);

		if ("reason" in answer) {
			setProblem(answer.reason);

			return undefined;
		}

		return answer;
	};
	const send = async <T,>(path: string, form: Record<string, string>): Promise<Partial<T> | undefined> => {
		const answer = await during<{ "body": Partial<T> }>(postWithReason<T>(submit, path, form));

		return answer?.body;
	};

	return {
		"busy": busy,
		"problem": problem,
		"setProblem": setProblem,
		"send": send,
		"link": async (path: string, form: Record<string, string>) => during(linkWith(submit, path, form)),
		// To the page `path` answers with, which comes back here: busy until then.
		"leave": async (path: string): Promise<void> => {
			const to = await send<{ "location": string }>(path, { "return": location.href });

			if (to?.location !== undefined) {
				setBusy(true);
				location.assign(to.location);
			}
		}
	};
}

/** The day a moment is in. */
function Day({ at }: { "at": number }) {
	return <wa-format-date date={new Date(at).toISOString()} />;
}

/** What to say of a way in that's another account's: merge it in (it holds nothing else), or keep them apart. */
function TakenBy({ what, taken, busy, onMerge }: { "what": string; "taken": Taken; "busy": boolean; "onMerge": () => void }) {
	if (!taken.mergeable) {
		return (
			<wa-callout variant="warning">
				That {what} is another account's (<code>{taken.account.slice(0, 8)}</code>), which holds more than it: a password, two-factor, a role or another way in. Sign in with it and delete that account first, or keep them apart.
			</wa-callout>
		);
	}

	return (
		<action-callout
			label={`That ${what} has an account of its own (${taken.account.slice(0, 8)}), with nothing else in it. Merge it into this one? That account is deleted, as deleting an account is, and its sign-ins end.`}
			choices={[{ "value": "merge", "label": "Merge it into this account", "variant": "brand" }]}
			choice={busy ? "merge" : undefined}
			onchoose={onMerge}
		/>
	);
}

/** Connecting GitHub (packages/api/README.md, *Linking accounts, and roles*): GitHub's authorize page, then back to this page with `link`,
 *  which this sign-in finishes. Needs a sign-in in the last 10 minutes: the API says so if not. */
function ConnectGitHub({ onChanged }: { "onChanged": () => void }) {
	const { busy, problem, setProblem, link, leave } = useAsking();
	const [taken, setTaken] = useState<{ "link": string } & Taken | undefined>();
	const finish = async (code: string, merge: boolean): Promise<void> => {
		const answer = await link("/account/github/finish", { "link": code, ...merge ? { "merge": "1" } : {} });

		if (answer === undefined) {
			return;
		}

		if ("taken" in answer) {
			setTaken({ "link": code, ...answer.taken });
		} else {
			onChanged();
		}
	};

	// Back from GitHub: the link (or why not) in the address, taken out of it at once.
	useEffect(() => {
		const here = new URL(location.href);
		const code = here.searchParams.get("link");
		const error = here.searchParams.get("link_error");

		if (code === null && error === null) {
			return;
		}

		here.searchParams.delete("link");
		here.searchParams.delete("link_error");
		history.replaceState(history.state, "", here.href);

		if (code === null) {
			setProblem(error === "access_denied" ? "Connecting GitHub was cancelled." : "GitHub didn't connect. Try again.");
		} else {
			void finish(code, false);
		}
	}, []);

	return (
		<div class="wa-stack">
			<p>Connect GitHub to sign in with it too, and, in the editor, to open private repositories and commit.</p>
			<status-line text={problem} variant="danger" />
			{taken !== undefined && <TakenBy what="GitHub account" taken={taken} busy={busy} onMerge={() => { void finish(taken.link, true); }} />}
			<div>
				<wa-button
					loading={busy}
					onClick={() => { void leave("/account/github"); }}
				>
					Connect GitHub
				</wa-button>
			</div>
		</div>
	);
}

/** Passkeys (packages/api/README.md, *Passkeys*): the account's, each removable; adding one goes to our passkey page (passkeys
 *  belong to the API's host, so they're made there) and back here with `passkey`, which this sign-in finishes. Adding and
 *  removing need a sign-in in the last 10 minutes: the API says so if not. */
function Passkeys({ account, onChanged }: { "account": Account; "onChanged": () => void }) {
	const { busy, problem, send, leave } = useAsking();
	const [added, setAdded] = useState(false);

	// Back from our passkey page: the code in the address, taken out of it at once, and the passkey added.
	useEffect(() => {
		const here = new URL(location.href);
		const code = here.searchParams.get("passkey");

		if (code === null) {
			return;
		}

		here.searchParams.delete("passkey");
		history.replaceState(history.state, "", here.href);
		void send("/account/passkey/finish", { "passkey": code }).then((done) => {
			if (done !== undefined) {
				setAdded(true);
				onChanged();
			}
		});
	}, []);

	return (
		<div class="wa-stack">
			<p>Sign in with your device instead: its fingerprint, face or PIN, or your password manager. Nothing to type, and it works only on our own sign-in page, so it can't be phished.</p>
			<status-line text={added ? "Your passkey is added. Choose “Sign in with a passkey” next time." : undefined} variant="success" />
			<status-line text={problem} variant="danger" />
			{account.passkeys.map((passkey) => (
				<heading-row key={passkey.id} heading={`Added ${new Date(passkey.createdAt).toLocaleDateString()}`}>
					<span>{passkey.lastUsedAt === null ? "Not used yet" : <>Last used <Day at={passkey.lastUsedAt} /></>} · {passkey.synced ? "synced" : "this device only"}</span>
					<wa-button
						slot="actions"
						size="s"
						appearance="plain"
						variant="danger"
						loading={busy}
						onClick={() => {
							void send("/account/passkey/remove", { "id": passkey.id }).then((done) => {
								if (done !== undefined) {
									onChanged();
								}
							});
						}}
					>
						Remove
					</wa-button>
				</heading-row>
			))}
			<div>
				<wa-button
					loading={busy}
					onClick={() => { void leave("/account/passkey"); }}
				>
					Add a passkey
				</wa-button>
			</div>
		</div>
	);
}

/** Adding an email to a GitHub account: the address, then the code we send it. Needs a sign-in in the last 10 minutes. */
function AddEmail({ onChanged }: { "onChanged": () => void }) {
	const { busy, problem, setProblem, send, link } = useAsking();
	const [sent, setSent] = useState<string | undefined>();
	const [code, setCode] = useState<string | undefined>();
	const [taken, setTaken] = useState<Taken | undefined>();
	const add = async (address: string, typed: string, merge: boolean): Promise<void> => {
		const answer = await link("/account/email", { "address": address, "code": typed, ...merge ? { "merge": "1" } : {} });

		if (answer === undefined) {
			return;
		}

		if ("taken" in answer) {
			setCode(typed);
			setTaken(answer.taken);
		} else {
			onChanged();
		}
	};

	if (sent === undefined) {
		return (
			<inline-form
				key="address"
				type="email"
				autocomplete="email"
				verbatim
				label="Add an email, to sign in with it too"
				action="Email me a code"
				busy={busy}
				problem={problem}
				onsend={({ detail }: CustomEvent<string>) => {
					void send("/account/email/code", { "address": detail }).then((done) => {
						if (done !== undefined) {
							setSent(detail);
						}
					});
				}}
			/>
		);
	}

	return (
		<div class="wa-stack">
			{taken === undefined
				? (
					<inline-form
						key="code"
						autocomplete="one-time-code"
						verbatim
						label={`The code we sent to ${sent}`}
						placeholder="ABCD-2345"
						action="Add it"
						busy={busy}
						onsend={({ detail }: CustomEvent<string>) => { void add(sent, detail, false); }}
					/>
				)
				: <TakenBy what="email" taken={taken} busy={busy} onMerge={() => { void add(sent, code ?? "", true); }} />}
			<status-line text={problem} variant="danger" />
			<div>
				<wa-button
					appearance="plain"
					onClick={() => {
						setSent(undefined);
						setTaken(undefined);
						setProblem(undefined);
					}}
				>
					Use another address
				</wa-button>
			</div>
		</div>
	);
}

function SetPassword({ account, onSet }: { "account": Account; "onSet": () => void }) {
	const { busy, problem, send } = useAsking();
	const [sent, setSent] = useState<string | undefined>();
	const [done, setDone] = useState(false);

	if (account.email === null) {
		return <p class="wa-color-text-quiet">A password signs in with your email, and this account has none yet: add one above.</p>;
	}

	if (done) {
		return <status-line text="Your password is set. Sign in with your email and it next time." variant="success" />;
	}

	if (sent === undefined) {
		return (
			<div class="wa-stack">
				<p>{account.password === null ? "Set a password" : "Change your password"}: we'll send a code to {account.email.address} first, to be sure it's you.</p>
				<status-line text={problem} variant="danger" />
				<div>
					<wa-button
						variant="brand"
						loading={busy}
						onClick={() => {
							void send<{ "address": string }>("/account/password/code", {}).then((body) => {
								if (body !== undefined) {
									setSent(body.address ?? account.email?.address);
								}
							});
						}}
					>
						Email me a code
					</wa-button>
				</div>
			</div>
		);
	}

	return (
		<form
			class="wa-stack"
			onSubmit={(event) => {
				event.preventDefault();

				const field = (name: string): string => (event.currentTarget.elements.namedItem(name) as HTMLInputElement).value;

				void send("/account/password", { "code": field("code"), "password": field("password") }).then((set) => {
					if (set !== undefined) {
						setDone(true);
						onSet();
					}
				});
			}}
		>
			<p class="wa-color-text-quiet">We sent a code to {sent}. It works for 10 minutes.</p>
			<wa-input name="code" label="Code" placeholder="ABCD-2345" autocomplete="one-time-code" required />
			<wa-input name="password" type="password" label="New password" hint="10 to 100 characters: letters, digits, spaces and the symbols on a US keyboard. Checked against known breaches." autocomplete="new-password" password-toggle required />
			<status-line text={problem} variant="danger" />
			<div><wa-button type="submit" variant="brand" loading={busy}>Save the password</wa-button></div>
		</form>
	);
}

/** Recovery codes, shown the once they exist: to save somewhere safe. */
function RecoveryCodes({ codes }: { "codes": string[] }) {
	return (
		<wa-callout variant="warning">
			<div class="wa-stack wa-gap-s">
				<strong>Save these recovery codes somewhere safe.</strong>
				<span>Each gets you in once if you lose your authenticator app. They won't be shown again.</span>
				<div class="wa-flank:end">
					<pre>{codes.join("\n")}</pre>
					<wa-copy-button value={codes.join("\n")} copy-label="Copy them all" />
				</div>
			</div>
		</wa-callout>
	);
}

/** Two-factor (C5): set it up (the app scans a QR code, then a code confirms it), or, when it's on, new recovery codes or
 *  turn it off, each with a code. Each needs a sign-in in the last 10 minutes: the API says so if not. */
function TwoFactor({ account, onChanged }: { "account": Account; "onChanged": () => void }) {
	const { busy, problem, send } = useAsking();
	const [setup, setSetup] = useState<{ "secret": string; "uri": string } | undefined>();
	const [codes, setCodes] = useState<string[] | undefined>();
	const withCode = (label: string, action: string, path: string, then: (body: Partial<{ "recoveryCodes": string[] }>) => void) => (
		<inline-form
			autocomplete="one-time-code"
			verbatim
			label={label}
			action={action}
			busy={busy}
			onsend={({ detail }: CustomEvent<string>) => {
				void send<{ "recoveryCodes": string[] }>(path, { "code": detail }).then((body) => {
					if (body !== undefined) {
						then(body);
					}
				});
			}}
		/>
	);

	return (
		<div class="wa-stack">
			<status-line text={problem} variant="danger" />
			{codes !== undefined && <RecoveryCodes codes={codes} />}
			{account.mfa === null && setup === undefined && (
				<>
					<p>Add a second step to signing in with your email or a password: a code from an authenticator app (1Password, Google Authenticator, Authy…).</p>
					<div>
						<wa-button
							variant="brand"
							loading={busy}
							onClick={() => {
								void send<{ "secret": string; "uri": string }>("/account/mfa/start", {}).then((body) => {
									if (body !== undefined) {
										setSetup({ "secret": body.secret ?? "", "uri": body.uri ?? "" });
									}
								});
							}}
						>
							Set up an authenticator app
						</wa-button>
					</div>
				</>
			)}
			{account.mfa === null && setup !== undefined && (
				<div class="wa-stack">
					<p>Scan this with your authenticator app, then type the code it shows.</p>
					<wa-qr-code class="account-qr wa-align-self-start" label="QR code for your authenticator app" value={setup.uri} size={192} error-correction="M" />
					<p class="wa-color-text-quiet">Or enter this key by hand: <code>{setup.secret.replaceAll(/(.{4})/gu, "$1 ").trim()}</code> <wa-copy-button value={setup.secret} copy-label="Copy the key" /></p>
					{withCode("Code from the app", "Turn on", "/account/mfa/confirm", (body) => {
						setCodes(body.recoveryCodes);
						setSetup(undefined);
						onChanged();
					})}
				</div>
			)}
			{account.mfa !== null && (
				<div class="wa-stack">
					<p>On since <Day at={account.mfa.enrolledAt} />. {account.mfa.recoveryLeft} recovery code{account.mfa.recoveryLeft === 1 ? "" : "s"} left.</p>
					{withCode("Code from the app", "New recovery codes", "/account/mfa/recovery", (body) => {
						setCodes(body.recoveryCodes);
						onChanged();
					})}
					{withCode("Code from the app, or a recovery code", "Turn off", "/account/mfa/off", () => {
						setCodes(undefined);
						onChanged();
					})}
				</div>
			)}
		</div>
	);
}

/** Two-factor by email (C6): a code by email after a password. Offered after the app, with what it doesn't protect
 *  against said plainly. Turning it on or off takes an emailed code. */
function EmailTwoFactor({ account, onChanged }: { "account": Account; "onChanged": () => void }) {
	const { busy, problem, send } = useAsking();
	const [sent, setSent] = useState(false);
	const turn = account.emailMfa === null ? "on" : "off";

	if (account.email === null) {
		return null;
	}

	return (
		<div class="wa-stack">
			<heading-row heading="Or: a code by email" level={3} />
			<wa-callout variant="neutral">
				A code by email after your password stops someone who has only your password. It doesn't stop someone who has your inbox: your inbox can reset your password too. An authenticator app, above, protects against both.
			</wa-callout>
			<p>{account.emailMfa === null ? "Off." : <>On since <Day at={account.emailMfa.enrolledAt} />: after a password, we email you a code.</>}{account.mfa !== null && account.emailMfa !== null ? " (With the authenticator app on, it's the app we ask for.)" : ""}</p>
			<status-line text={problem} variant="danger" />
			{sent ? (
				<inline-form
					autocomplete="one-time-code"
					verbatim
					label={`The code we sent to ${account.email.address}`}
					action={turn === "on" ? "Turn on" : "Turn off"}
					busy={busy}
					onsend={({ detail }: CustomEvent<string>) => {
						void send("/account/mfa/email", { "turn": turn, "code": detail }).then((done) => {
							if (done !== undefined) {
								setSent(false);
								onChanged();
							}
						});
					}}
				/>
			) : (
				<div>
					<wa-button
						loading={busy}
						onClick={() => {
							void send("/account/mfa/email/code", { "turn": turn }).then((done) => {
								if (done !== undefined) {
									setSent(true);
								}
							});
						}}
					>
						{turn === "on" ? "Turn on: email me a code" : "Turn off: email me a code"}
					</wa-button>
				</div>
			)}
		</div>
	);
}

/** Your account, by `api`; `heading` off where the app titles it already (the editor's dialog). */
export function AccountPage({ api, heading = true }: { "api": AccountApi; "heading"?: boolean }) {
	const [account, setAccount] = useState<Account | undefined>();
	const [login, setLogin] = useState<string | undefined>();
	const [reads, setReads] = useState(0);
	const [failed, setFailed] = useState<string | undefined>();

	useEffect(() => {
		setFailed(undefined);
		api.get<Account>("/account").then((answer) => {
			setAccount(answer);

			if (answer.githubId !== null) {
				void api.loginOf?.(answer.githubId).then(setLogin);
			}
		}, (error: unknown) => {
			// A sign-in that's ended (a 401: it expired, or was ended elsewhere) or an API out of reach: said here, rather than
			// a spinner forever and an uncaught error for the editor to report.
			setFailed(/: 401$/u.test(error instanceof Error ? error.message : String(error)) ? "You're signed out. Sign in again to see your account." : "Your account couldn't be loaded. Try again in a moment.");
		});
	}, [reads]);

	if (failed !== undefined || account === undefined) {
		return <async-view busy={failed === undefined} problem={failed} />;
	}

	const row = (method: string, detail: ComponentChildren) => <tr key={method}><td>{method}</td><td>{detail}</td></tr>;

	return (
		<Api.Provider value={api}>
			<section class="wa-stack wa-gap-l">
				{heading && <heading-row heading="Your account" level={1} />}
				<data-table label="How you sign in" wrap>
					<table>
						<tbody>
							{row("GitHub", account.githubId === null ? "Not connected" : login ?? `GitHub user ${account.githubId}`)}
							{row("Email", account.email?.address ?? "None")}
							{row("Password", account.password === null ? "Not set" : <>Set <Day at={account.password.setAt} /></>)}
							{row("Passkeys", account.passkeys.length === 0 ? "None" : String(account.passkeys.length))}
							{row("Two-factor", [account.mfa === null ? undefined : `an authenticator app, ${account.mfa.recoveryLeft} recovery codes left`, account.emailMfa === null ? undefined : "a code by email after a password"].filter((part) => part !== undefined).join("; ") || "Off")}
						</tbody>
					</table>
				</data-table>
				{(account.githubId === null || account.email === null) && (
					<>
						<heading-row heading="Ways to sign in" level={2} />
						{account.githubId === null && (
							<ConnectGitHub
								onChanged={() => {
									setReads(reads + 1);
								}}
							/>
						)}
						{account.email === null && (
							<AddEmail
								onChanged={() => {
									setReads(reads + 1);
								}}
							/>
						)}
					</>
				)}
				<heading-row heading="Passkeys" level={2} />
				<Passkeys
					account={account}
					onChanged={() => {
						setReads(reads + 1);
					}}
				/>
				<heading-row heading="Two-factor" level={2} />
				<TwoFactor
					account={account}
					onChanged={() => {
						setReads(reads + 1);
					}}
				/>
				<EmailTwoFactor
					account={account}
					onChanged={() => {
						setReads(reads + 1);
					}}
				/>
				<heading-row heading="Password" level={2} />
				<SetPassword
					account={account}
					onSet={() => {
						setReads(reads + 1);
					}}
				/>
				<p><code>{account.user}</code></p>
			</section>
		</Api.Provider>
	);
}
