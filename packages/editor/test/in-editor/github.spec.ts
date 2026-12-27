/**
 * The editor with GitHub, signed in, as a person has it (shell/sign-in.tsx, session.ts, repo-load.tsx, git-clone.ts,
 * git-push.ts; the workbench's git-push.ts and the terminal's git): signing in from the GitHub button — the request pushed
 * to the API, its start page, back signed in — a repository loaded, cloned through the API, the offer to fast-forward once
 * GitHub has moved ahead, caught up, and a commit pushed back by who's signed in. The API and its GitHub are the test's own
 * (api-stand-in.ts), routed (page.route) for an editor whose API is its origin's /__test-api: nothing real is touched.
 * Runs in the editor: Run File.
 */
import { expect, test } from "@playwright/test";

import { apiStandIn, TEST_API } from "./api-stand-in";
import { changesPanel, openEditor, openFile, openTerminal, READABLE_TERMINAL, retype } from "./editor";

const ENDED = {
	"status": "completed",
	"conclusion": "failure",
	"started_at": "2026-12-24T10:00:00Z",
	"completed_at": "2026-12-24T10:01:00Z"
};

const FAILED_RUN = {
	"id": 7,
	"name": "ci",
	...ENDED,
	"head_branch": "main",
	"created_at": "2026-12-24T10:00:00Z",
	"run_started_at": "2026-12-24T10:00:00Z"
};

test("what isn't pushed, and the runs, are kept while another repository is loaded, and come back with their own", async ({ page }) => {
	const api = apiStandIn({
		"repositories": {
			"ann/app": {
				"files": {
					...READABLE_TERMINAL,
					"README.md": "# app\n",
					"notes.md": "- one\n",
					"hello.mjs": "console.log(\"hello\");\n"
				},
				"message": "First"
			},
			"ann/other": {
				"files": { ...READABLE_TERMINAL, "OTHER.md": "# other\n" },
				"message": "Other"
			}
		}
	});

	await page.route(`**${TEST_API}/**`, api.handle);

	const workbench = await openEditor(page, READABLE_TERMINAL, { "api": TEST_API });
	const connection = page.locator("[role=group][aria-label='GitHub']");
	const github = page.locator("icon-button[label^='GitHub']");
	const load = async (repository: string, file: string): Promise<void> => {
		if (!await connection.isVisible()) {
			await github.click({ "timeout": 30_000 });
		}

		await connection.locator("wa-input input").fill(repository, { "timeout": 30_000 });
		await connection.locator("wa-button", { "hasText": /^\s*Load/u }).click();
		await expect(workbench.getByRole("treeitem", { "name": file, "exact": true })).toBeVisible({ "timeout": 120_000 });
	};

	await github.click({ "timeout": 30_000 });
	await connection.locator("wa-button", { "hasText": "Sign in" }).click({ "timeout": 30_000 });
	await expect(connection).toContainText("Signed in as ann", { "timeout": 60_000 });
	await load("ann/app", "notes.md");

	// A run, then a commit, and a file not committed, neither pushed.
	await openFile(workbench, "notes.md");

	const first = await openTerminal(workbench);
	// (typed so what it prints isn't in what's typed)
	const ran = "clear && until ls .silo/local/runs/*/*.clp > /dev/null 2>&1; do sleep 1; done; echo its run is \"kept\"\n";

	await first.input.pressSequentially("node hello.mjs\n");
	await expect(first.output).toContainText(/hello\.mjs\s*hello/u, { "timeout": 60_000 });
	await first.input.pressSequentially(ran);
	await expect(first.output).toContainText("its run is kept", { "timeout": 60_000 });
	await first.input.pressSequentially("echo '- two' >> notes.md && git commit -a -m Mine && echo draft > draft.md\n");
	await expect(first.output).toContainText("1 file changed", { "timeout": 60_000 });
	await expect(workbench.getByRole("treeitem", { "name": "draft.md", "exact": true })).toBeVisible({ "timeout": 30_000 });

	await load("ann/other", "OTHER.md");
	await expect(workbench.getByRole("treeitem", { "name": "draft.md", "exact": true })).toBeHidden({ "timeout": 30_000 });
	await first.input.pressSequentially("clear && ls .silo/local && echo listed\n");
	await expect(first.output).toContainText(/elsewhere[\s\S]*listed/u, { "timeout": 30_000 });
	await expect(first.output).not.toContainText("raw");

	// GitHub moved ahead meanwhile, and the page was loaded again: its own comes back as it was left, and offers to catch up.
	api.repository("ann/app").commit({ "CHANGELOG.md": "- Second\n" }, "Second");
	await page.waitForTimeout(1000);
	await page.goto(await page.url());
	await expect(workbench.getByRole("treeitem", { "name": "OTHER.md", "exact": true })).toBeVisible({ "timeout": 120_000 });
	await load("ann/app", "draft.md");
	await expect(workbench.locator(".notifications-toasts")).toContainText("ann/app is as you left it, with 1 commit and 1 changed file that aren't pushed.", { "timeout": 30_000 });
	await expect(connection).toContainText("GitHub's main has 1 commit this workspace doesn't.", { "timeout": 120_000 });
	await connection.locator("wa-button[aria-label='Fast-forward']").click();
	await expect(connection).toContainText("Merged GitHub", { "timeout": 120_000 });
	await expect(workbench.getByRole("treeitem", { "name": "CHANGELOG.md", "exact": true })).toBeVisible({ "timeout": 60_000 });
	await openFile(workbench, "notes.md");

	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("clear && git log --oneline | cut -c9- | tr '\\n' ' ' && cat notes.md draft.md\n");
	await expect(output).toContainText(/into main Mine Second First - one\s*- two\s*draft/u, { "timeout": 60_000 });
	await input.pressSequentially(ran);
	await expect(output).toContainText("its run is kept", { "timeout": 30_000 });
});

test("signed out, a public repository loads and is brought up to date, and a push, or one that isn't public, asks for a sign-in", async ({ page }) => {
	const api = apiStandIn({
		"repositories": {
			"ann/app": {
				"files": { ...READABLE_TERMINAL, "README.md": "# app\n" },
				"message": "First"
			}
		}
	});

	await page.route("https://api.github.com/**", api.signedOut);
	await page.route("https://cors.isomorphic-git.org/**", api.signedOut);

	const workbench = await openEditor(page, READABLE_TERMINAL);
	const connection = page.locator("[role=group][aria-label='GitHub']");

	await page.locator("icon-button[label^='GitHub']").click({ "timeout": 30_000 });
	await connection.locator("wa-input input").fill("ann/app", { "timeout": 30_000 });
	await connection.locator("wa-button", { "hasText": /^\s*Load/u }).click();
	await expect(workbench.getByRole("treeitem", { "name": "README.md", "exact": true })).toBeVisible({ "timeout": 120_000 });
	expect(api.asked).toContain("POST /github/git/ann/app.git/git-upload-pack");

	api.repository("ann/app").commit({ "CHANGELOG.md": "- Second\n" }, "Second");

	const { input, output } = await openTerminal(workbench);

	await input.pressSequentially("git pull\n");
	await expect(workbench.getByRole("treeitem", { "name": "CHANGELOG.md", "exact": true })).toBeVisible({ "timeout": 60_000 });
	await input.pressSequentially("clear && git push\n");
	await expect(output).toContainText("signed in with GitHub", { "timeout": 60_000 });

	// One GitHub doesn't show, as a private one loaded before signing out: the proxy isn't told its name.
	await input.pressSequentially("clear && sed -i s/app/secret/ .git/config && echo elsewhere && git fetch\n");
	await expect(output).toContainText(/elsewhere\s*fatal[\s\S]*signed in with GitHub/u, { "timeout": 60_000 });
	expect(api.asked).toContain("GET /github/api/repos/ann/secret");
	expect(api.asked.filter((call) => call.includes("/github/git/ann/secret"))).toEqual([]);
});

test("files written before a repository is loaded are kept, and come back once it's closed", async ({ page }) => {
	const api = apiStandIn({
		"repositories": {
			"ann/app": {
				"files": { "README.md": "# app\n", "notes.md": "- one\n" },
				"message": "First"
			}
		}
	});

	await page.route(`**${TEST_API}/**`, api.handle);

	const workbench = await openEditor(page, READABLE_TERMINAL, { "api": TEST_API });
	const connection = page.locator("[role=group][aria-label='GitHub']");
	const github = page.locator("icon-button[label^='GitHub']");
	const mine = workbench.getByRole("treeitem", { "name": "mine.txt", "exact": true });
	const notes = workbench.getByRole("treeitem", { "name": "notes.md", "exact": true });

	// (written here, not given to openEditor, whose files the page signing in comes back to hasn't got)
	const { input } = await openTerminal(workbench);

	await input.pressSequentially("echo written first > mine.txt\n");
	await expect(mine).toBeVisible({ "timeout": 60_000 });
	await page.waitForTimeout(1000);
	await github.click({ "timeout": 30_000 });
	await connection.locator("wa-button", { "hasText": "Sign in" }).click({ "timeout": 30_000 });
	await expect(connection).toContainText("Signed in as ann", { "timeout": 60_000 });
	await expect(mine).toBeVisible({ "timeout": 120_000 });
	await expect(async () => {
		if (!await connection.isVisible()) {
			await github.click({ "timeout": 1000 });
		}

		await connection.locator("wa-input input").fill("ann/app", { "timeout": 1000 });
	}).toPass({ "timeout": 60_000 });
	await connection.locator("wa-button", { "hasText": /^\s*Load/u }).click();
	await expect(notes.or(connection.getByText("Repo not found"))).toBeVisible({ "timeout": 120_000 });
	await expect(mine).toBeHidden({ "timeout": 30_000 });
	await expect(workbench.locator(".notifications-toasts")).toContainText("Your files that were in no repository are kept", { "timeout": 30_000 });
	expect(new URL(await page.url()).pathname).toMatch(/\/ann\/app$/u);

	await github.click({ "timeout": 30_000 });
	await connection.locator("wa-button", { "hasText": "Close ann/app" }).click({ "timeout": 30_000 });
	await expect(mine).toBeVisible({ "timeout": 60_000 });
	await expect(notes).toBeHidden({ "timeout": 30_000 });
	expect(await mine.evaluate((element, attribute) => element.getAttribute(attribute), "role")).toBe("treeitem");
	expect(new URL(await page.url()).pathname).not.toMatch(/\/ann\/app$/u);
});

test("signed in from the GitHub button, a repository loads, catches up with GitHub, and takes a push", async ({ page }) => {
	const api = apiStandIn({
		"repositories": {
			"ann/app": {
				"files": { "README.md": "# app\n", "src/index.ts": "export const answer = 42;\n" },
				"message": "First"
			}
		},
		// (GitHub's answer once it has that commit: its CI ran, and its lint failed)
		"answers": {
			"GET /github/api/repos/ann/app/actions/runs": (_form, url) => ({
				"workflow_runs": [
					{
						...FAILED_RUN,
						"head_sha": url.searchParams.get("head_sha")
					}
				]
			}),
			"GET /github/api/repos/ann/app/actions/runs/7": FAILED_RUN,
			"GET /github/api/repos/ann/app/actions/runs/7/jobs": {
				"jobs": [
					{
						"id": 71,
						"name": "lint",
						...ENDED,
						"steps": [
							{ "number": 1, "name": "Run lint", ...ENDED }
						]
					}
				]
			},
			"GET /github/api/repos/ann/app/actions/jobs/71/logs": "2026-12-24T10:00:03.2Z index.ts has a semicolon too many\n"
		}
	});

	await page.route(`**${TEST_API}/**`, api.handle);

	const workbench = await openEditor(page, READABLE_TERMINAL, { "api": TEST_API });
	const connection = page.locator("[role=group][aria-label='GitHub']");
	const github = page.locator("icon-button[label^='GitHub']");

	// Signing in: the request pushed to the API with a proof of the key, its start page, and back, signed in.
	await github.click({ "timeout": 30_000 });
	await connection.locator("wa-button", { "hasText": "Sign in" }).click({ "timeout": 30_000 });
	await expect(connection).toContainText("Signed in as ann", { "timeout": 60_000 });

	const { origin } = new URL(await page.url());

	expect([
		api.seen.pushed.get("client_id"),
		api.seen.pushed.get("redirect_uri"),
		api.seen.pushed.get("code_challenge_method")
	]).toEqual(["editor", `${origin}/`, "S256"]);
	expect(api.seen.proof.split(".").length).toBe(3);
	expect([
		api.seen.started.get("client_id"),
		api.seen.started.get("request_uri")
	]).toEqual(["editor", "urn:ietf:params:oauth:request_uri:stand-in"]);

	// A repository, loaded: cloned through the API's git.
	// (the panel again: back from signing in, the page is a new one; its one input, owner/repo)
	if (!await connection.isVisible()) {
		await github.click();
	}

	await connection.locator("wa-input input").fill("ann/app", { "timeout": 30_000 });
	await connection.locator("wa-button", { "hasText": "Load" }).click();
	await expect(workbench.getByRole("treeitem", { "name": "README.md", "exact": true })).toBeVisible({ "timeout": 120_000 });
	expect(api.asked.some((call) => call.startsWith("POST /github/git/ann/app.git/git-upload-pack"))).toBe(true);

	// GitHub moves ahead: the next load offers to fast-forward, and catching up brings its commit in.
	api.repository("ann/app").commit({ "CHANGELOG.md": "- Second\n" }, "Second");
	await page.goto(await page.url());
	await expect(connection).toContainText("GitHub's main has 1 commit this workspace doesn't.", { "timeout": 120_000 });
	await connection.locator("wa-button[aria-label='Fast-forward']").click();
	await expect(connection).toContainText("Caught up with GitHub (1 files).", { "timeout": 120_000 });
	await expect(workbench.getByRole("treeitem", { "name": "CHANGELOG.md", "exact": true })).toBeVisible({ "timeout": 60_000 });

	// A change, committed and pushed from the terminal: GitHub has it, by who's signed in.
	await openFile(workbench, "src/index.ts");
	await retype(workbench, "export const answer = 43;\n");

	const terminal = await openTerminal(workbench);

	await terminal.input.pressSequentially("git commit -a -m \"Ask again\"\n");
	await expect(terminal.output).toContainText("1 file changed", { "timeout": 60_000 });
	await terminal.input.pressSequentially("git push\n");
	await expect(terminal.output).toContainText("main -> main", { "timeout": 120_000 });

	const tip = api.repository("ann/app").tip();

	expect([
		tip.message,
		tip.author.split(" ").slice(0, 2).join(" "),
		tip.files["src/index.ts"]
	]).toEqual(["Ask again", "ann <4242+ann@users.noreply.github.com>", "export const answer = 43;\n"]);

	// How it did there, without leaving the editor: its CI's run, and what the step that failed printed (F-111).
	await terminal.input.pressSequentially("gh run list --commit $(git rev-parse HEAD) --json headSha,conclusion --jq '.[0] | \"\\(.headSha[0:7]) \\(.conclusion)\"'\n");
	await expect(terminal.output).toContainText(`${api.repository("ann/app").refs.get("refs/heads/main").slice(0, 7)} failure`, { "timeout": 60_000 });
	await terminal.input.pressSequentially("gh run view 7 --log-failed\n");
	await expect(terminal.output).toContainText("index.ts has a semicolon too many", { "timeout": 60_000 });

	// Another, from the changes panel: committing there pushes too, in one step, and says so.
	await retype(workbench, "export const answer = 44;\n");
	const { row, message, commit, push, outcome } = await changesPanel(page);

	// (its own row: what the last commit of everything shared of its runs may be listed too)
	await expect(row(/(^|\s)src\/index\.ts/u)).toBeVisible({ "timeout": 60_000 });
	await expect(commit).toContainText("and push");
	await message.fill("Once more");
	await commit.click();
	await expect(outcome).toContainText(/^Committed \w{7} and pushed main/u, { "timeout": 120_000 });
	expect([api.repository("ann/app").tip().message, api.repository("ann/app").tip().files["src/index.ts"]]).toEqual(["Once more", "export const answer = 44;\n"]);

	// A commit made and not pushed waits, and the panel offers to push it: Push sends it, committing nothing (D-34).
	await retype(workbench, "export const answer = 45;\n");
	await terminal.input.pressSequentially("git commit -a -m \"Waits\"\n");

	await expect(push).toBeVisible({ "timeout": 60_000 });
	await push.click();
	await expect(outcome).toContainText("Pushed main", { "timeout": 120_000 });
	await expect(push).toBeHidden({ "timeout": 60_000 });
	expect([api.repository("ann/app").tip().message, api.repository("ann/app").tip().files["src/index.ts"]]).toEqual(["Waits", "export const answer = 45;\n"]);

	// And from the top bar's Commit button: everything changed, committed and pushed, and the field empty for the next.
	await retype(workbench, "export const answer = 46;\n");

	const popover = page.locator("[role=group][aria-label='Commit and push']");

	await page.locator("icon-button[label^='Commit and push to ann/app']").click();
	await expect(popover).toContainText("ann/app", { "timeout": 30_000 });
	await popover.locator("wa-input input").fill("From the bar");
	await popover.locator("wa-button", { "hasText": "Commit and push" }).click();
	await expect(popover.locator("status-line[variant='success']")).toContainText("and pushed main", { "timeout": 120_000 });
	await expect(popover.locator("wa-input input")).toHaveValue("");
	expect([api.repository("ann/app").tip().message, api.repository("ann/app").tip().files["src/index.ts"]]).toEqual(["From the bar", "export const answer = 46;\n"]);
});
