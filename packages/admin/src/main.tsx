/**
 * The admin app (packages/api/README.md, "Admin app"). Signed out, Web Awesome's login card: one button, to the API's sign-in page (PAR, via
 * util/auth/client). Signed in, `GET /admin/me` says what the user's roles allow: nothing (a page that says so), or the
 * app shell (`<wa-page>`, its navigation in one slot) with the pages in views.tsx, by the address's hash.
 */
import "theme";
import "@brianjenkins94/action-callout";
import "@brianjenkins94/async-view";
import "@brianjenkins94/confirm-inline";
import "@brianjenkins94/data-table";
import "@brianjenkins94/heading-row";
import "@brianjenkins94/inline-form";
import "@brianjenkins94/stat-card";
import "@brianjenkins94/status-line";
import "theme/components/page";
import "theme/components/card";
import "theme/components/button";
import "theme/components/badge";
import "theme/components/breadcrumb";
import "theme/components/breadcrumb-item";
import "theme/components/callout";
import "theme/components/spinner";
import "theme/components/input";
import "theme/components/checkbox";
import "theme/components/select";
import "theme/components/option";
import "theme/components/copy-button";
import "theme/components/format-date";
import "theme/components/format-number";
import "theme/components/relative-time";
import "theme/components/dialog";
import "theme/components/divider";
import "theme/components/progress-bar";
import "theme/components/qr-code";
import { accountStyles } from "theme/styles/account";
import { adminStyles } from "theme/styles/admin";
import { AccountPage } from "account";
import type { ComponentChildren } from "preact";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import { ArchitecturePage } from "./architecture";
import { loginOf } from "./logins";
import { errorsPageFor } from "./errors";
import { QueuePage } from "./queue";
import { TimelinePage } from "./timeline";
import { MailPage } from "./mail";
import type { Maintenance, SwitchState } from "./maintenance";
import { KillSwitch, MaintenanceBanner, PausedBanner, Switches } from "./maintenance";
import { get, session, SIGNED_OUT, submit } from "./session";
import { Audit } from "./audit";
import { Sessions } from "./sessions";
import { TrafficPage } from "./traffic";
import { Permissions } from "./ui";
import { UnusualPage } from "./unusual";
import { Overview, UserPage, Users } from "./users";

adminStyles();

accountStyles();

/** Your account (packages/account), through the admin API. */
const ACCOUNT = { "get": get, "submit": submit, "loginOf": loginOf };

interface Me { "user": string; "roles": string[]; "permissions": string[]; "maintenance": Maintenance; "switches": SwitchState[] }

/** Where the hash says we are: a page and its query. */
function useRoute(): { "path": string; "query": URLSearchParams } {
	const read = (): { "path": string; "query": URLSearchParams } => {
		const [path = "/", query = ""] = location.hash.replace(/^#/u, "").split("?");

		return { "path": path === "" ? "/" : path, "query": new URLSearchParams(query) };
	};
	const [route, setRoute] = useState(read);

	useEffect(() => {
		const changed = (): void => {
			setRoute(read());
		};

		window.addEventListener("hashchange", changed);

		return () => {
			window.removeEventListener("hashchange", changed);
		};
	}, []);

	return route;
}

/** One card, in the middle of the page: what's shown to who isn't in. */
function Alone({ heading, children }: { "heading": string; "children": ComponentChildren }) {
	return (
		<div class="auth-screen wa-stack wa-align-items-center wa-justify-content-center">
			<wa-card class="auth-card">
				<div class="wa-stack wa-gap-l">
					<heading-row heading={heading} level={1} />
					{children}
				</div>
			</wa-card>
		</div>
	);
}

function SignIn({ problem }: { "problem"?: string }) {
	const [busy, setBusy] = useState(false);

	return (
		<Alone heading="Admin">
			<p class="wa-caption-m">Sign in to look after accounts, sign-ins and the audit log.</p>
			{problem !== undefined && <wa-callout variant="danger">{problem}</wa-callout>}
			<wa-button variant="brand" loading={busy} onClick={() => {
				setBusy(true);
				session.signIn().catch(() => {
					setBusy(false);
				});
			}}>Sign in</wa-button>
		</Alone>
	);
}

/** Signed in with no role: nothing to look after, but your own account (a password, C3; linking; passkeys). Open at
 *  `#/account`, so coming back from GitHub or our passkey page (`link`, `passkey` in the address) lands there to finish. */
function NoAccess({ me, onSignOut }: { "me": Me; "onSignOut": () => void }) {
	const [account, setAccount] = useState(() => location.hash === "#/account");

	if (account) {
		return (
			<main class="wa-stack wa-gap-l">
				<div>
					<wa-button
						appearance="plain"
						onClick={() => {
							history.replaceState(history.state, "", location.pathname + location.search);
							setAccount(false);
						}}
					>
						Back
					</wa-button>
				</div>
				<AccountPage api={ACCOUNT} />
			</main>
		);
	}

	return (
		<Alone heading="No access">
			<p>You're signed in, but this sign-in holds no admin roles. <code>{me.user}</code></p>
			<p class="wa-color-text-quiet">Roles go with a sign-in made with GitHub or a passkey, or with an authenticator app as its second step.</p>
			<div class="wa-cluster">
				<wa-button
					appearance="outlined"
					onClick={() => {
						location.hash = "#/account";
						setAccount(true);
					}}
				>
					Your account
				</wa-button>
				<wa-button appearance="outlined" onClick={onSignOut}>Sign out</wa-button>
			</div>
		</Alone>
	);
}

function Shell({ me, onSignOut }: { "me": Me; "onSignOut": () => void }) {
	const { path, query } = useRoute();
	const [login, setLogin] = useState<string | undefined>();
	const page = path === "/users" ? <Users />
		: path.startsWith("/users/") ? <UserPage id={decodeURIComponent(path.slice("/users/".length))} />
			: path === "/sessions" ? <Sessions />
				: path.startsWith("/sessions/") ? <TimelinePage id={decodeURIComponent(path.slice("/sessions/".length))} />
				: path === "/audit" ? <Audit query={query} />
					: path === "/traffic" ? <TrafficPage query={query} />
						: path === "/unusual" ? <UnusualPage />
							: path === "/architecture" ? <ArchitecturePage query={query} />
								: path === "/mail" ? <MailPage query={query} />
								: path === "/errors" || path.startsWith("/errors/") ? errorsPageFor(path, query)
									: path === "/queue" ? <QueuePage query={query} />
									: path === "/account" ? <AccountPage api={ACCOUNT} />
								: <Overview switch={me.permissions.includes("maintenance:switch") ? <><KillSwitch maintenance={me.maintenance} /><Switches switches={me.switches} /></> : undefined} />;
	const link = (href: string, label: string, active: boolean) => <wa-button href={href} data-drawer="close" size="s" variant={active ? "brand" : "neutral"} appearance={active ? "filled" : "plain"}>{label}</wa-button>;

	useEffect(() => {
		void get<{ "users": { "id": string; "githubId": number | null }[] }>("/users").then(({ users }) => users.find((user) => user.id === me.user)).then((self) => (self === undefined || self.githubId === null ? undefined : loginOf(self.githubId))).then(setLogin, () => undefined);
	}, [me.user]);

	return (
		<wa-page>
			<header slot="header" class="wa-split">
				<div class="wa-cluster">
					<wa-button data-toggle-nav appearance="plain" class="wa-mobile-only">Menu</wa-button>
					<strong>Admin</strong>
				</div>
				<div class="wa-cluster wa-gap-s">
					<span class="wa-caption-m">{login ?? ""} {me.roles.map((role) => <wa-badge key={role} variant="brand">{role}</wa-badge>)}</span>
					<wa-button size="s" appearance="outlined" onClick={onSignOut}>Sign out</wa-button>
				</div>
			</header>
			<nav slot="navigation" class="wa-stack wa-gap-2xs wa-align-items-start">
				{link("#/", "Overview", path === "/")}
				{link("#/users", "Users", path.startsWith("/users"))}
				{link("#/sessions", "Sign-ins", path === "/sessions")}
				{link("#/audit", "Audit log", path === "/audit")}
				{link("#/unusual", "Unusual", path === "/unusual")}
				{link("#/queue", "Queue", path === "/queue")}
				{link("#/errors", "Errors", path.startsWith("/errors"))}
				{link("#/mail", "Mail", path === "/mail")}
				{link("#/traffic", "Traffic", path === "/traffic")}
				{link("#/architecture", "Architecture", path === "/architecture")}
				{link("#/account", "Your account", path === "/account")}
			</nav>
			<main class="wa-stack wa-gap-l">
				<MaintenanceBanner maintenance={me.maintenance} canSwitch={me.permissions.includes("maintenance:switch")} />
				<PausedBanner switches={me.switches} canSwitch={me.permissions.includes("maintenance:switch")} />
				<Permissions.Provider value={me.permissions}>{page}</Permissions.Provider>
			</main>
		</wa-page>
	);
}

function App() {
	const [state, setState] = useState<{ "kind": "loading" } | { "kind": "signedOut"; "problem"?: string } | { "kind": "in"; "me": Me }>({ "kind": "loading" });
	const signOut = (): void => {
		void session.signOut().finally(() => {
			setState({ "kind": "signedOut" });
		});
	};

	useEffect(() => {
		const ended = (): void => {
			setState({ "kind": "signedOut", "problem": "Your sign-in ended. Sign in again." });
		};

		window.addEventListener(SIGNED_OUT, ended);

		void (async () => {
			try {
				await session.completeSignIn();
			} catch {
				setState({ "kind": "signedOut", "problem": "Signing in didn't complete. Try again." });

				return;
			}

			if (!session.isSignedIn()) {
				setState({ "kind": "signedOut" });

				return;
			}

			try {
				setState({ "kind": "in", "me": await get<Me>("/me") });
			} catch (error) {
				// Refused because the sign-in ended (an admin ended it, or it ran out): the client has signed out. Or the API is
				// down for maintenance (the kill switch), when only the owner gets through.
				const down = error instanceof Error && / 503$/u.test(error.message);

				setState({ "kind": "signedOut", "problem": down ? "The API is down for maintenance. Only the owner can sign in until it's back." : session.isSignedIn() ? "Couldn't reach the API." : "Your sign-in ended. Sign in again." });
			}
		})();

		return () => {
			window.removeEventListener(SIGNED_OUT, ended);
		};
	}, []);

	return state.kind === "loading" ? <div class="auth-screen wa-stack wa-align-items-center wa-justify-content-center"><wa-spinner /></div>
		: state.kind === "signedOut" ? <SignIn problem={state.problem} />
			: state.me.roles.length === 0 ? <NoAccess me={state.me} onSignOut={signOut} />
				: <Shell me={state.me} onSignOut={signOut} />;
}

render(<App />, document.querySelector("#app") as HTMLElement);
